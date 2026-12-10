// Corregir el monto declarado de un cierre (caja-correcciones-winners S4):
// el cajero declaró 71.200 y eran 60.000. La corrección queda en
// correccioncaja, la diferencia guardada al cerrar no cambia y el ticket
// devuelve las dos (al cerrar y actual) más antes/después/motivo.
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/declaradoCierre.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "corrección de caja: monto declarado del cierre",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, Registro, ctrl, aperturaId, cierreId, grupoIngreso;
    let cajaId = null;
    const cajero = "test-declarado";
    const admin = { id: "test-declarado-admin", isAdmin: "S" };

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
    const corregir = (user, body) =>
      llamar(ctrl.corregirDeclarado, { user, params: { aperturaId }, body });

    before(async () => {
      db = require("../../config/db");
      Registro = require("../../models/registrodiariocaja.model");
      ctrl = require("../../controllers/correccion.controller");
      for (const u of [cajero, admin.id]) {
        await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [u]);
        await q("DELETE FROM usuario WHERE UsuarioId = ?", [u]);
        await q(
          `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
             UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado)
           VALUES (?, 'TEST', 'DECLARADO', ?, 'x', ?, 'A')`,
          [u, `${u}@x.local`, u === admin.id ? "S" : "N"]
        );
      }
      const g = await q(
        "SELECT TipoGastoGrupoId AS id FROM tipogastogrupo WHERE TipoGastoId = 2 AND TipoGastoGrupoId NOT IN (2, 4, 5, 6) ORDER BY 1 LIMIT 1"
      );
      grupoIngreso = g[0].id;
      const c = await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-DECLARADO', 0)`);
      cajaId = c.insertId;

      const ap = await Registro.aperturaCierreTransaccional({
        esApertura: true, cajaId, monto: 0, usuarioId: cajero, cajaDescripcion: "TEST-DECLARADO",
      });
      aperturaId = ap.registroId;
    });

    after(async () => {
      if (!db) return;
      try {
        if (aperturaId) await q("DELETE FROM correccioncaja WHERE AperturaId = ?", [aperturaId]);
        for (const u of [cajero, admin.id]) {
          await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [u]);
        }
        if (cajaId) await q("DELETE FROM caja WHERE CajaId = ?", [cajaId]);
        for (const u of [cajero, admin.id]) {
          await q("DELETE FROM usuario WHERE UsuarioId = ?", [u]);
        }
      } finally {
        await db.end();
      }
    });

    test("con el turno abierto: 409", async () => {
      const r = await corregir(admin, { monto: 60000, motivo: "Declaró mal" });
      assert.equal(r.status, 409);
      assert.match(r.body.message, /abierto/i);
    });

    test("cierre declarado de más: queda sobrante -11.200 guardado", async () => {
      await Registro.registrarPagoTx({
        usuarioId: cajero,
        pago: { TipoGastoId: 2, TipoGastoGrupoId: grupoIngreso, monto: 60000, detalle: "TEST venta" },
      });
      const ci = await Registro.aperturaCierreTransaccional({
        esApertura: false, cajaId, monto: 71200, usuarioId: cajero, cajaDescripcion: "TEST-DECLARADO",
      });
      cierreId = ci.registroId;
      const fila = await q("SELECT DiferenciaCierre AS d FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?", [cierreId]);
      assert.equal(Number(fila[0].d), -11200);
    });

    test("sin motivo o con monto inválido: 400", async () => {
      assert.equal((await corregir(admin, { monto: 60000, motivo: "" })).status, 400);
      for (const m of [-1, "abc", "", null, 10.5, true, false, [60000], { m: 1 }]) {
        assert.equal((await corregir(admin, { monto: m, motivo: "Declaró mal" })).status, 400, String(m));
      }
    });

    test("un cajero sin permiso de supervisor no puede: 403 y no cambia nada", async () => {
      const r = await corregir({ id: cajero, isAdmin: "N" }, { monto: 60000, motivo: "Declaró mal" });
      assert.equal(r.status, 403);
      const fila = await q("SELECT RegistroDiarioCajaMonto AS m FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?", [cierreId]);
      assert.equal(Number(fila[0].m), 71200);
    });

    test("el supervisor corrige: cierre en 60.000, historial y DiferenciaCierre intacta", async () => {
      const r = await corregir(admin, { monto: 60000, motivo: "Declaró mal el cajero" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const fila = await q(
        "SELECT RegistroDiarioCajaMonto AS m, DiferenciaCierre AS d FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?",
        [cierreId]
      );
      assert.equal(Number(fila[0].m), 60000);
      assert.equal(Number(fila[0].d), -11200);
      const corr = await q(
        "SELECT UsuarioId AS u, CorreccionCajaMotivo AS mo FROM correccioncaja WHERE AperturaId = ? AND CorreccionCajaEntidadId = ?",
        [aperturaId, cierreId]
      );
      assert.equal(corr.length, 1);
      assert.equal(corr[0].u, admin.id);
      assert.equal(corr[0].mo, "Declaró mal el cajero");
    });

    test("corregir al mismo monto: 409 y no agrega otra corrección", async () => {
      const r = await corregir(admin, { monto: 60000, motivo: "Otra vez lo mismo" });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.match(r.body.message, /60\.000/);
      const corr = await q(
        "SELECT COUNT(*) AS n FROM correccioncaja WHERE AperturaId = ? AND CorreccionCajaEntidadId = ?",
        [aperturaId, cierreId]
      );
      assert.equal(Number(corr[0].n), 1);
    });

    test("el ticket devuelve la diferencia al cerrar, la actual y la corrección", async () => {
      const r = await llamar(ctrl.getTicket, { user: admin, params: { aperturaId } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.diferenciaAlCerrar, -11200);
      assert.equal(r.body.diferenciaActual, 0);
      assert.deepEqual(r.body.declaradoCorregido, {
        antes: 71200,
        despues: 60000,
        motivo: "Declaró mal el cajero",
      });
    });
  }
);
