// Dos arreglos chicos, contra la base:
//
// 1) Borrar algo que otros registros usan (una suscripción con pagos, un plan
//    con suscripciones, un cliente con suscripciones) responde 400 con el
//    aviso de "tiene registros asociados". Antes respondía 500 "Error
//    interno": los controladores buscaban el texto de MySQL y Postgres
//    responde con el código 23503 (utils/errors.js esClaveForaneaEnUso).
//
// 2) El egreso que anula un pago viejo (marcado con AnulaPagoId, migración
//    029) no se puede pasar a ingreso desde Registro Diario Caja.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/*.test.js
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "borrar registros en uso y editar anulaciones de pago",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db;
    const ids = {};

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    // Llama al controlador como Express: { status, body }.
    const llamar = (fn, req) =>
      new Promise((resolve, reject) => {
        let status = 200;
        const res = {
          status(c) {
            status = c;
            return res;
          },
          json: (body) => resolve({ status, body }),
        };
        Promise.resolve(fn({ user: { id: "TEST-BA" }, query: {}, ...req }, res)).catch(reject);
      });

    before(async () => {
      db = require("../../config/db");
      ids.cliente = (
        await q(`INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-BA', 'MI')`)
      ).insertId;
      ids.plan = (
        await q(
          `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
           VALUES ('TEST-BA', 30, 0, 1, 'MENSUAL')`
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
      await q(
        `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
         VALUES (?, 1000, 'CO', CURRENT_DATE, 'TEST-BA')`,
        [ids.suscripcion]
      );
      ids.caja = (
        await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-BA', 0)`)
      ).insertId;
      ids.anulacion = (
        await q(
          `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
              TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, AnulaPagoId)
           VALUES (?, NOW(), 1, 6, 'Anul. pago #424242 Transferencia', 1000, 424242)`,
          [ids.caja]
        )
      ).insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        if (ids.caja) {
          await q("DELETE FROM correccioncaja WHERE UsuarioId = 'TEST-BA'");
          await q("DELETE FROM registrodiariocaja WHERE CajaId = ?", [ids.caja]);
          await q("DELETE FROM caja WHERE CajaId = ?", [ids.caja]);
        }
        await q("DELETE FROM cambioestado WHERE UsuarioId = 'TEST-BA'");
        if (ids.suscripcion) {
          await q("DELETE FROM pago WHERE SuscripcionId = ?", [ids.suscripcion]);
          await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [ids.suscripcion]);
        }
        if (ids.plan) await q("DELETE FROM plan WHERE PlanId = ?", [ids.plan]);
        if (ids.cliente) await q("DELETE FROM clientes WHERE ClienteId = ?", [ids.cliente]);
      } finally {
        await db.end();
      }
    });

    test("suscripción con pagos: 400 con el aviso y no se borra nada", async () => {
      const ctrl = require("../../controllers/suscripcion.controller");
      const r = await llamar(ctrl.delete, { params: { id: String(ids.suscripcion) } });
      assert.equal(r.status, 400);
      assert.equal(
        r.body.message,
        "No se puede eliminar la suscripción porque tiene registros asociados."
      );
      assert.equal((await q("SELECT 1 FROM suscripcion WHERE SuscripcionId = ?", [ids.suscripcion])).length, 1);
      // Y el historial de cambios no registra una eliminación que no pasó.
      const hist = await q(
        "SELECT 1 FROM cambioestado WHERE CambioEstadoEntidad = 'SUSCRIPCION' AND CambioEstadoEntidadId = ?",
        [ids.suscripcion]
      );
      assert.equal(hist.length, 0);
    });

    test("plan con suscripciones: 400 con el aviso", async () => {
      const ctrl = require("../../controllers/plan.controller");
      const r = await llamar(ctrl.delete, { params: { id: String(ids.plan) } });
      assert.equal(r.status, 400);
      assert.equal(r.body.message, "No se puede eliminar el plan porque tiene registros asociados.");
    });

    test("cliente con suscripciones: 400 con el aviso", async () => {
      const ctrl = require("../../controllers/cliente.controller");
      const r = await llamar(ctrl.deleteCliente, { params: { id: String(ids.cliente) } });
      assert.equal(r.status, 400);
      assert.equal(r.body.message, "No se puede eliminar el cliente porque tiene movimientos asociados.");
    });

    test("una anulación de pago no se puede pasar a ingreso; el monto sí se corrige", async () => {
      const Correccion = require("../../models/correccionCaja.model");
      const editar = async (body) => {
        const conn = await db.promise().getConnection();
        try {
          await conn.beginTransaction();
          const r = await Correccion.editarRegistroTx(conn, {
            registroId: ids.anulacion,
            body,
            motivo: "test",
            usuarioId: "TEST-BA",
            autorizar: () => ({ ok: true }),
          });
          await conn.commit();
          return r;
        } catch (e) {
          await conn.rollback().catch(() => {});
          throw e;
        } finally {
          conn.release();
        }
      };
      await assert.rejects(editar({ TipoGastoId: 2 }), (e) => {
        assert.equal(e.status, 409);
        assert.match(e.message, /anula el pago #424242/);
        return true;
      });
      const [fila] = await q(
        "SELECT TipoGastoId, AnulaPagoId FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?",
        [ids.anulacion]
      );
      assert.equal(Number(fila.TipoGastoId), 1);
      await editar({ RegistroDiarioCajaMonto: 900 });
      const [despues] = await q(
        "SELECT RegistroDiarioCajaMonto AS monto, AnulaPagoId FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?",
        [ids.anulacion]
      );
      assert.equal(Number(despues.monto), 900);
      assert.equal(Number(despues.AnulaPagoId), 424242);
    });
  }
);
