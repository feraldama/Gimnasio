// Eliminar un movimiento suelto (egreso, ingreso manual o "Anul. pago" de una
// anulación vieja) desde Corrección de caja. Caso que lo motivó: pruebas del
// admin anuladas que quedaron como egresos en un turno cerrado y salían en
// los reportes.
//
// Reglas: sólo turnos cerrados (como "Cargar egreso que faltó"), supervisor,
// dentro del plazo, con motivo, y queda en correccioncaja. Los cobros, las
// ventas, las aperturas y los cierres tienen su propia corrección.
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/eliminarMovimiento.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "corrección de caja: eliminar un movimiento suelto",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, Registro, ctrl, ctrlRegistro;
    const admin = { id: "test-elimov-admin", isAdmin: "S" };
    const otro = { id: "test-elimov-otro", isAdmin: "N" };
    const ids = {};

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );
    const llamar = async (fn, req) => {
      let status = 200;
      let body;
      const res = {
        status(s) { status = s; return this; },
        json(b) { body = b; return this; },
      };
      await fn(req, res);
      return { status, body };
    };
    const eliminar = (user, id, motivo) =>
      llamar(ctrl.eliminarMovimiento, { user, params: { id }, body: { motivo } });
    const existe = async (id) =>
      (await q("SELECT 1 FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?", [id])).length === 1;
    const cajon = async () =>
      Number((await q("SELECT CajaMonto AS m FROM caja WHERE CajaId = ?", [ids.caja]))[0].m);
    const correcciones = () =>
      q("SELECT * FROM correccioncaja WHERE UsuarioId = ? ORDER BY CorreccionCajaId", [admin.id]);
    const movimiento = async (tipo, grupo, detalle, monto, extra = {}) =>
      (
        await q(
          `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
              TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId,
              PagoId, AnulaPagoId)
           VALUES (?, NOW(), ?, ?, ?, ?, ?, ?, ?)`,
          [ids.caja, tipo, grupo, detalle, monto, admin.id, extra.pagoId ?? null, extra.anulaPagoId ?? null]
        )
      ).insertId;
    const abrirCerrar = (esApertura) =>
      Registro.aperturaCierreTransaccional({
        esApertura, cajaId: ids.caja, monto: 0, usuarioId: admin.id, cajaDescripcion: "TEST-ELIMOV",
      });

    before(async () => {
      db = require("../../config/db");
      Registro = require("../../models/registrodiariocaja.model");
      ctrl = require("../../controllers/correccion.controller");
      ctrlRegistro = require("../../controllers/registroDiarioCaja.controller");
      for (const u of [admin, otro]) {
        await q("DELETE FROM correccioncaja WHERE UsuarioId = ?", [u.id]);
        await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [u.id]);
        await q("DELETE FROM usuario WHERE UsuarioId = ?", [u.id]);
        await q(
          `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
             UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado)
           VALUES (?, 'TEST', 'ELIMOV', ?, 'x', ?, 'A')`,
          [u.id, `${u.id}@x.local`, u.isAdmin]
        );
      }
      ids.caja = (await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-ELIMOV', 0)`)).insertId;

      // Turno cerrado con: una anulación vieja en efectivo, un salario, un
      // cobro vinculado a un pago (PagoId sin pago real: sólo importa la marca).
      await abrirCerrar(true);
      ids.anulacion = await movimiento(1, 1, "Anul. pago #999 Contado", 50000, { anulaPagoId: 999 });
      ids.salario = await movimiento(1, 11, "Salario de prueba", 120000);
      ids.cobro = await movimiento(2, 1, "Cobro gimnasio #999", 150000, { pagoId: 999 });
      await abrirCerrar(false);
      const [ap] = await q(
        `SELECT MIN(RegistroDiarioCajaId) AS a, MAX(RegistroDiarioCajaId) AS c FROM registrodiariocaja
         WHERE CajaId = ? AND TipoGastoGrupoId = 2`,
        [ids.caja]
      );
      ids.apertura = ap.a;
      ids.cierre = ap.c;

      // Segundo turno, abierto.
      await abrirCerrar(true);
      ids.abierto = await movimiento(1, 11, "Egreso turno abierto", 30000);
      ids.abierto2 = await movimiento(1, 11, "Egreso turno abierto 2", 30000);
    });

    after(async () => {
      if (!db) return;
      try {
        for (const u of [admin, otro]) await q("DELETE FROM correccioncaja WHERE UsuarioId = ?", [u.id]);
        if (ids.caja) {
          await q("DELETE FROM registrodiariocaja WHERE CajaId = ?", [ids.caja]);
          await q("DELETE FROM caja WHERE CajaId = ?", [ids.caja]);
        }
        for (const u of [admin, otro]) await q("DELETE FROM usuario WHERE UsuarioId = ?", [u.id]);
      } finally {
        await db.end();
      }
    });

    test("sin motivo: 400 y el movimiento queda", async () => {
      const r = await eliminar(admin, ids.anulacion, "");
      assert.equal(r.status, 400);
      assert.ok(await existe(ids.anulacion));
    });

    test("quien no es supervisor: 403 y el movimiento queda", async () => {
      const r = await eliminar(otro, ids.anulacion, "Prueba del admin, no existió");
      assert.equal(r.status, 403);
      assert.ok(await existe(ids.anulacion));
      assert.equal((await correcciones()).length, 0);
    });

    test("un cobro, una apertura o un cierre: 409 y quedan", async () => {
      for (const id of [ids.cobro, ids.apertura, ids.cierre]) {
        const r = await eliminar(admin, id, "Prueba del admin, no existió");
        assert.equal(r.status, 409, `id ${id}: ${r.body?.message}`);
        assert.ok(await existe(id));
      }
    });

    test("un movimiento de un turno abierto: 409 y queda", async () => {
      const r = await eliminar(admin, ids.abierto, "Prueba del admin, no existió");
      assert.equal(r.status, 409);
      assert.match(r.body.message, /turno sigue abierto/);
      assert.ok(await existe(ids.abierto));
    });

    test("supervisor borra la anulación vieja: se va, queda en correccioncaja y no mueve el cajón", async () => {
      const antes = await cajon();
      const r = await eliminar(admin, ids.anulacion, "Prueba del admin, no existió");
      assert.equal(r.status, 200, r.body?.message);
      assert.equal(await existe(ids.anulacion), false);
      assert.equal(await cajon(), antes);
      const c = (await correcciones()).at(-1);
      assert.equal(c.CorreccionCajaEntidad, "REGISTRO");
      assert.equal(c.CorreccionCajaAccion, "ELIMINAR");
      assert.equal(Number(c.CorreccionCajaEntidadId), ids.anulacion);
      assert.equal(Number(c.AperturaId), ids.apertura);
      assert.equal(Number(c.CierreId), ids.cierre);
      assert.equal(c.CorreccionCajaMotivo, "Prueba del admin, no existió");
      assert.equal(c.CorreccionCajaAntes.RegistroDiarioCajaDetalle, "Anul. pago #999 Contado");
      assert.equal(r.body.data.correccionId, Number(c.CorreccionCajaId));
    });

    test("el salario también se puede borrar; el resto del turno queda", async () => {
      const r = await eliminar(admin, ids.salario, "Cargado en la caja equivocada");
      assert.equal(r.status, 200, r.body?.message);
      assert.equal(await existe(ids.salario), false);
      assert.ok(await existe(ids.cobro));
    });

    test("Registro Diario Caja sigue borrando en un turno abierto sin pedir motivo", async () => {
      const r = await llamar(ctrlRegistro.delete, { user: admin, params: { id: ids.abierto2 }, body: {}, query: {} });
      assert.equal(r.status, 200, r.body?.message);
      assert.equal(await existe(ids.abierto2), false);
    });
  }
);
