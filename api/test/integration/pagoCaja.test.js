// Pago desde el POS contra la base: el movimiento y el ajuste del cajón van
// juntos, sobre la caja abierta del usuario, y PUT /caja/:id/monto ya no tira
// 500 (el bug del 2026-12-05: el pago se grababa y la pantalla mostraba error).
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/pagoCaja.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "caja: pago desde el POS",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, Registro, cajaCtrl, usuarioId, grupoEgreso;
    let cajaId = null;

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );
    const montoCaja = async () =>
      Number((await q("SELECT CajaMonto AS m FROM caja WHERE CajaId = ?", [cajaId]))[0].m);
    const pago = (extra = {}) => ({
      TipoGastoId: 1,
      TipoGastoGrupoId: grupoEgreso,
      monto: 120000,
      detalle: "TEST salario",
      ...extra,
    });

    before(async () => {
      db = require("../../config/db");
      Registro = require("../../models/registrodiariocaja.model");
      cajaCtrl = require("../../controllers/caja.controller");
      // Usuario sin turnos abiertos en otras cajas: se crea uno de prueba.
      usuarioId = "test-pago-pos";
      await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [usuarioId]);
      await q("DELETE FROM usuario WHERE UsuarioId = ?", [usuarioId]);
      await q(
        `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
           UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado)
         VALUES (?, 'TEST', 'PAGO', 'test-pago-pos@x.local', 'x', 'N', 'A')`,
        [usuarioId]
      );
      const g = await q(
        "SELECT TipoGastoGrupoId AS id FROM tipogastogrupo WHERE TipoGastoId = 1 AND TipoGastoGrupoId <> 2 ORDER BY 1 LIMIT 1"
      );
      assert.ok(g.length, "hace falta un grupo de egreso");
      grupoEgreso = g[0].id;
      const c = await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-PAGO', 0)`);
      cajaId = c.insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [usuarioId]);
        if (cajaId) await q("DELETE FROM caja WHERE CajaId = ?", [cajaId]);
        await q("DELETE FROM usuario WHERE UsuarioId = ?", [usuarioId]);
      } finally {
        await db.end();
      }
    });

    test("sin caja abierta: 409 y no graba nada", async () => {
      await assert.rejects(
        Registro.registrarPagoTx({ usuarioId, pago: pago() }),
        (e) => e.status === 409 && /caja abierta/i.test(e.message)
      );
      const n = await q("SELECT COUNT(*) AS n FROM registrodiariocaja WHERE UsuarioId = ?", [usuarioId]);
      assert.equal(Number(n[0].n), 0);
    });

    test("con caja abierta: graba el egreso en esa caja y descuenta el cajón", async () => {
      await Registro.aperturaCierreTransaccional({
        esApertura: true, cajaId, monto: 500000, usuarioId, cajaDescripcion: "TEST-PAGO",
      });
      const r = await Registro.registrarPagoTx({ usuarioId, pago: pago() });
      assert.equal(Number(r.CajaId), cajaId);
      assert.equal(Number(r.RegistroDiarioCajaMonto), 120000);
      assert.equal(r.RegistroDiarioCajaDetalle, "TEST salario");
      assert.equal(await montoCaja(), 380000);
    });

    test("un ingreso suma al cajón", async () => {
      const g = await q(
        "SELECT TipoGastoGrupoId AS id FROM tipogastogrupo WHERE TipoGastoId = 2 AND TipoGastoGrupoId <> 2 ORDER BY 1 LIMIT 1"
      );
      await Registro.registrarPagoTx({
        usuarioId,
        pago: pago({ TipoGastoId: 2, TipoGastoGrupoId: g[0].id, monto: 20000 }),
      });
      assert.equal(await montoCaja(), 400000);
    });

    test("grupo inexistente para ese tipo: 400 y el cajón no cambia", async () => {
      await assert.rejects(
        Registro.registrarPagoTx({ usuarioId, pago: pago({ TipoGastoGrupoId: 32000 }) }),
        (e) => e.status === 400
      );
      assert.equal(await montoCaja(), 400000);
    });

    test("después del cierre vuelve a rechazar con 409", async () => {
      await Registro.aperturaCierreTransaccional({
        esApertura: false, cajaId, monto: 400000, usuarioId, cajaDescripcion: "TEST-PAGO",
      });
      await assert.rejects(
        Registro.registrarPagoTx({ usuarioId, pago: pago() }),
        (e) => e.status === 409
      );
    });

    test("PUT /caja/:id/monto devuelve la caja actualizada (antes: 500)", async () => {
      let status = 200;
      let body;
      const res = {
        status(s) { status = s; return this; },
        json(b) { body = b; return this; },
      };
      await cajaCtrl.updateMonto({ params: { id: cajaId }, body: { CajaMonto: 1234 } }, res);
      assert.equal(status, 200);
      assert.equal(Number(body.CajaId), cajaId);
      assert.equal(Number(body.CajaMonto), 1234);
      assert.equal(await montoCaja(), 1234);
    });
  }
);
