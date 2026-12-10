// Anular desde Pagos con las reglas de Corrección de caja
// (caja-correcciones-winners S7), contra la base: DELETE /api/pagos/:id pide
// motivo y aplica plazo y supervisor. Quien tiene PAGOS eliminar puede anular
// en su propio turno abierto; un cobro sin vínculo a caja, sólo un supervisor.
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/pagoAnularReglas.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "anular desde Pagos: motivo, plazo y supervisor",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, Registro, ctrl;
    const admin = { id: "test-pagoreglas-admin", isAdmin: "S" };
    const cajero = { id: "test-pagoreglas-cajero", isAdmin: "N" };
    const ids = { suscripciones: [] };

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );
    const anular = async (user, pagoId, body) => {
      let status = 200;
      let respuesta;
      const res = {
        status(s) { status = s; return this; },
        json(b) { respuesta = b; return this; },
      };
      await ctrl.delete({ user, params: { id: String(pagoId) }, body }, res);
      return { status, body: respuesta };
    };
    const existe = async (pagoId) =>
      Number((await q("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]))[0].n) === 1;
    const local = (d) => {
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:00`;
    };

    // Cobro con su movimiento en la caja `cajaId` a nombre de `usuarioId`.
    const cobro = async ({ cajaId, usuarioId, fecha = null, vinculado = true }) => {
      const s = (
        await q(
          `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
              SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
           VALUES (?, ?, CURRENT_DATE, CURRENT_DATE + 30, 'A', 0)`,
          [ids.cliente, ids.plan]
        )
      ).insertId;
      ids.suscripciones.push(s);
      const p = (
        await q(
          `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
           VALUES (?, 150000, 'TR', CURRENT_DATE, ?)`,
          [s, usuarioId]
        )
      ).insertId;
      if (vinculado) {
        await q(
          `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
              TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId, PagoId)
           VALUES (?, ${fecha ? "?" : "NOW()"}, 2, 6, 'Cobro gimnasio TEST', 150000, ?, ?)`,
          fecha ? [cajaId, local(fecha), usuarioId, p] : [cajaId, usuarioId, p]
        );
      }
      return p;
    };
    const registroTurno = (cajaId, usuarioId, tipo, fecha) =>
      q(
        `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
            TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId)
         VALUES (?, ?, ?, 2, 'TEST turno', 0, ?)`,
        [cajaId, local(fecha), tipo, usuarioId]
      );
    const abrir = (cajaId, usuarioId, esApertura) =>
      Registro.aperturaCierreTransaccional({
        esApertura, cajaId, monto: 0, usuarioId, cajaDescripcion: "TEST-PAGOREGLAS",
      });

    before(async () => {
      db = require("../../config/db");
      Registro = require("../../models/registrodiariocaja.model");
      ctrl = require("../../controllers/pago.controller");
      for (const u of [admin, cajero]) {
        await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [u.id]);
        await q("DELETE FROM usuario WHERE UsuarioId = ?", [u.id]);
        await q(
          `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
             UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado)
           VALUES (?, 'TEST', 'PAGOREGLAS', ?, 'x', ?, 'A')`,
          [u.id, `${u.id}@x.local`, u.isAdmin]
        );
      }
      ids.cliente = (
        await q(`INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-PAGOREGLAS', 'MI')`)
      ).insertId;
      ids.plan = (
        await q(
          `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
           VALUES ('TEST-PAGOREGLAS', 30, 150000, 1, 'MENSUAL')`
        )
      ).insertId;
      ids.cajaAdmin = (await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-PAGOREGLAS-A', 0)`)).insertId;
      ids.cajaCajero = (await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-PAGOREGLAS-C', 0)`)).insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        for (const u of [admin, cajero]) await q("DELETE FROM correccioncaja WHERE UsuarioId = ?", [u.id]);
        for (const c of [ids.cajaAdmin, ids.cajaCajero]) {
          if (!c) continue;
          await q("DELETE FROM registrodiariocaja WHERE CajaId = ?", [c]);
          await q("DELETE FROM caja WHERE CajaId = ?", [c]);
        }
        for (const s of ids.suscripciones) {
          await q("DELETE FROM pago WHERE SuscripcionId = ?", [s]);
          await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [s]);
        }
        if (ids.plan) await q("DELETE FROM plan WHERE PlanId = ?", [ids.plan]);
        if (ids.cliente) await q("DELETE FROM clientes WHERE ClienteId = ?", [ids.cliente]);
        for (const u of [admin, cajero]) await q("DELETE FROM usuario WHERE UsuarioId = ?", [u.id]);
      } finally {
        await db.end();
      }
    });

    test("sin motivo: 400 y el cobro queda", async () => {
      await abrir(ids.cajaAdmin, admin.id, true);
      const p = await cobro({ cajaId: ids.cajaAdmin, usuarioId: admin.id });
      const r = await anular(admin, p, {});
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.ok(await existe(p));
    });

    test("supervisor con motivo: anula y guarda ese motivo", async () => {
      const p = await cobro({ cajaId: ids.cajaAdmin, usuarioId: admin.id });
      const r = await anular(admin, p, { motivo: "Cobro cargado dos veces" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(await existe(p), false);
      const c = await q(
        "SELECT CorreccionCajaMotivo AS m FROM correccioncaja WHERE CorreccionCajaEntidad = 'PAGO' AND CorreccionCajaEntidadId = ?",
        [p]
      );
      assert.equal(c.length, 1);
      assert.equal(c[0].m, "Cobro cargado dos veces");
      await abrir(ids.cajaAdmin, admin.id, false);
    });

    test("quien no es supervisor puede anular en su propio turno abierto", async () => {
      await abrir(ids.cajaCajero, cajero.id, true);
      const p = await cobro({ cajaId: ids.cajaCajero, usuarioId: cajero.id });
      const r = await anular(cajero, p, { motivo: "Me equivoqué de socio" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(await existe(p), false);
      await abrir(ids.cajaCajero, cajero.id, false);
    });

    test("quien no es supervisor, sobre un turno cerrado: 403 y el cobro queda", async () => {
      await abrir(ids.cajaAdmin, admin.id, true);
      const p = await cobro({ cajaId: ids.cajaAdmin, usuarioId: admin.id });
      await abrir(ids.cajaAdmin, admin.id, false);
      const r = await anular(cajero, p, { motivo: "Cobro duplicado" });
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.ok(await existe(p));
    });

    test("turno cerrado hace más que el plazo: 409 aun para un supervisor", async () => {
      const hace = (dias, h) => {
        const d = new Date();
        d.setDate(d.getDate() - dias);
        d.setHours(h, 0, 0, 0);
        return d;
      };
      await registroTurno(ids.cajaAdmin, admin.id, 2, hace(40, 8));
      const p = await cobro({ cajaId: ids.cajaAdmin, usuarioId: admin.id, fecha: hace(40, 10) });
      await registroTurno(ids.cajaAdmin, admin.id, 1, hace(40, 20));
      const r = await anular(admin, p, { motivo: "Cobro duplicado" });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.match(r.body.message, /días/);
      assert.ok(await existe(p));
    });

    test("cobro sin vínculo a caja: sólo un supervisor (403 para el resto)", async () => {
      await abrir(ids.cajaCajero, cajero.id, true);
      const p = await cobro({ cajaId: ids.cajaCajero, usuarioId: cajero.id, vinculado: false });
      const r = await anular(cajero, p, { motivo: "Cobro viejo duplicado" });
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.ok(await existe(p));
      await abrir(ids.cajaCajero, cajero.id, false);
    });
  }
);
