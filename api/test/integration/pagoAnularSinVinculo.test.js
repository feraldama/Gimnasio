// Anular un pago viejo, sin movimiento de caja vinculado (DELETE /pagos/:id
// por el camino "comportamiento anterior" de pago.controller.delete).
//
// Ese camino borra el pago y registra un egreso en la caja abierta de quien
// anula. El egreso usa el grupo del MEDIO del pago, que del lado de los
// egresos es otra categoría, así que el Tablero y Control de caja necesitan
// saber que es una anulación y no un gasto: queda marcado con AnulaPagoId
// (migración 029). Antes sólo se reconocía por el texto del detalle, y si
// alguien lo editaba volvía a contar como gasto.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/*.test.js
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "anular un pago sin vínculo a caja",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ctrl;
    const USUARIO = "TEST-AP";
    const ids = {};

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    const anular = (pagoId) =>
      new Promise((resolve, reject) => {
        let status = 200;
        const res = {
          status(c) {
            status = c;
            return res;
          },
          json: (body) => resolve({ status, body }),
        };
        Promise.resolve(
          // Desde S7 de caja-correcciones-winners: motivo obligatorio y, sin
          // vínculo a caja, sólo un supervisor.
          ctrl.delete(
            {
              params: { id: String(pagoId) },
              user: { id: USUARIO, isAdmin: "S" },
              body: { motivo: "Anulación de prueba" },
            },
            res
          )
        ).catch(reject);
      });

    const limpiar = async () => {
      if (ids.caja) {
        await q("DELETE FROM registrodiariocaja WHERE CajaId = ?", [ids.caja]);
        await q("DELETE FROM caja WHERE CajaId = ?", [ids.caja]);
      }
      if (ids.suscripcion) {
        await q("DELETE FROM pago WHERE SuscripcionId = ?", [ids.suscripcion]);
        await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [ids.suscripcion]);
      }
      if (ids.plan) await q("DELETE FROM plan WHERE PlanId = ?", [ids.plan]);
      if (ids.cliente) await q("DELETE FROM clientes WHERE ClienteId = ?", [ids.cliente]);
      await q("DELETE FROM usuario WHERE UsuarioId = ?", [USUARIO]);
    };

    before(async () => {
      db = require("../../config/db");
      ctrl = require("../../controllers/pago.controller");
      await q("DELETE FROM usuario WHERE UsuarioId = ?", [USUARIO]);
      await q(
        `INSERT INTO usuario (UsuarioId, UsuarioContrasena, UsuarioNombre, UsuarioApellido,
            UsuarioCorreo, UsuarioIsAdmin, UsuarioEstado, LocalId)
         VALUES (?, '', 'Anula', 'Test', '', 'N', 'I', 0)`,
        [USUARIO]
      );
      ids.caja = (
        await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-AP', 500000)`)
      ).insertId;
      // Caja abierta de quien anula.
      await q(
        `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
            TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId)
         VALUES (?, NOW(), 2, 2, 'Apertura', 0, ?)`,
        [ids.caja, USUARIO]
      );
      ids.cliente = (
        await q(
          `INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-AP', 'MI')`
        )
      ).insertId;
      ids.plan = (
        await q(
          `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
           VALUES ('TEST-AP', 30, 0, 1, 'MENSUAL')`
        )
      ).insertId;
      ids.suscripcion = (
        await q(
          `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
              SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
           VALUES (?, ?, CURRENT_DATE, CURRENT_DATE + 30, 'A', 0)`,
          [ids.cliente, ids.plan]
        )
      ).insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        await limpiar();
      } finally {
        await db.end();
      }
    });

    test("borra el pago y deja el egreso marcado con el pago que anula", async () => {
      // Pago viejo: sin movimiento de caja con su PagoId.
      const pagoId = (
        await q(
          `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
           VALUES (?, 120000, 'CO', CURRENT_DATE, ?)`,
          [ids.suscripcion, USUARIO]
        )
      ).insertId;

      const r = await anular(pagoId);
      assert.equal(r.status, 200, JSON.stringify(r.body));

      assert.equal((await q("SELECT 1 FROM pago WHERE PagoId = ?", [pagoId])).length, 0);
      const egresos = await q(
        `SELECT AnulaPagoId, PagoId, TipoGastoId, RegistroDiarioCajaDetalle AS detalle,
                RegistroDiarioCajaMonto AS monto
           FROM registrodiariocaja WHERE CajaId = ? AND TipoGastoId = 1`,
        [ids.caja]
      );
      assert.equal(egresos.length, 1);
      assert.equal(Number(egresos[0].AnulaPagoId), pagoId);
      // PagoId queda vacío: con él el pago (ya borrado) tomaría la hora de
      // este movimiento en los reportes por día de trabajo.
      assert.equal(egresos[0].PagoId, null);
      assert.equal(Number(egresos[0].monto), 120000);
      assert.match(egresos[0].detalle, new RegExp(`^Anul\\. pago #${pagoId} `));
      const [caja] = await q("SELECT CajaMonto FROM caja WHERE CajaId = ?", [ids.caja]);
      assert.equal(Number(caja.CajaMonto), 380000, "un pago contado sale del cajón");
    });
  }
);
