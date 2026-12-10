// Turno de un día sin caja abierta (caja-correcciones-winners S3), contra la
// base: lo crea un supervisor, queda en correccioncaja, se le pueden cargar
// egresos con la corrección existente y no rompe turnos abiertos (el estado
// de una caja se deduce por ids, y el turno pasado se crea con ids nuevos).
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/turnoPasado.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "corrección de caja: turno de un día anterior",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, Registro, ctrl, grupoEgreso;
    let cajaId = null;
    let otraCajaId = null;
    const admin = { id: "test-tpasado-admin", isAdmin: "S" };
    const otro = "test-tpasado-otro";
    const creados = [];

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
    const ayer = () => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    const body = (extra = {}) => ({
      CajaId: cajaId,
      fecha: ayer(),
      horaApertura: "08:00",
      horaCierre: "12:00",
      montoApertura: 50000,
      montoCierre: 110000,
      motivo: "No se abrió la caja de la cantina",
      ...extra,
    });
    const crear = (user, b) => llamar(ctrl.crearTurnoPasado, { user, body: b });

    before(async () => {
      db = require("../../config/db");
      Registro = require("../../models/registrodiariocaja.model");
      ctrl = require("../../controllers/correccion.controller");
      for (const u of [admin.id, otro]) {
        await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [u]);
        await q("DELETE FROM usuario WHERE UsuarioId = ?", [u]);
        await q(
          `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
             UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado)
           VALUES (?, 'TEST', 'TPASADO', ?, 'x', ?, 'A')`,
          [u, `${u}@x.local`, u === admin.id ? "S" : "N"]
        );
      }
      const g = await q(
        "SELECT TipoGastoGrupoId AS id FROM tipogastogrupo WHERE TipoGastoId = 1 AND TipoGastoGrupoId <> 2 ORDER BY 1 LIMIT 1"
      );
      grupoEgreso = g[0].id;
      cajaId = (await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-TPASADO', 0)`)).insertId;
      otraCajaId = (await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-TPASADO-2', 0)`)).insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        for (const id of creados) await q("DELETE FROM correccioncaja WHERE AperturaId = ?", [id]);
        for (const u of [admin.id, otro]) {
          await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [u]);
        }
        for (const id of [cajaId, otraCajaId]) {
          if (id) await q("DELETE FROM caja WHERE CajaId = ?", [id]);
        }
        for (const u of [admin.id, otro]) {
          await q("DELETE FROM usuario WHERE UsuarioId = ?", [u]);
        }
      } finally {
        await db.end();
      }
    });

    test("sin motivo o con datos inválidos: 400", async () => {
      assert.equal((await crear(admin, body({ motivo: "" }))).status, 400);
      assert.equal((await crear(admin, body({ horaCierre: "07:00" }))).status, 400);
    });

    test("quien no es supervisor: 403", async () => {
      const r = await crear({ id: otro, isAdmin: "N" }, body());
      assert.equal(r.status, 403);
    });

    test("caja inexistente: 404", async () => {
      assert.equal((await crear(admin, body({ CajaId: 2000000000 }))).status, 404);
    });

    test("si la caja tiene un turno abierto (de otro usuario): 409", async () => {
      const ap = await Registro.aperturaCierreTransaccional({
        esApertura: true, cajaId, monto: 0, usuarioId: otro, cajaDescripcion: "TEST-TPASADO",
      });
      const r = await crear(admin, body());
      assert.equal(r.status, 409);
      assert.match(r.body.message, /abierto/i);
      await Registro.aperturaCierreTransaccional({
        esApertura: false, cajaId, monto: 0, usuarioId: otro, cajaDescripcion: "TEST-TPASADO",
      });
      assert.ok(ap.registroId);
    });

    test("si el supervisor tiene un turno abierto en otra caja: 409", async () => {
      await Registro.aperturaCierreTransaccional({
        esApertura: true, cajaId: otraCajaId, monto: 0, usuarioId: admin.id, cajaDescripcion: "TEST-TPASADO-2",
      });
      const r = await crear(admin, body());
      assert.equal(r.status, 409);
      assert.match(r.body.message, /abierto/i);
      await Registro.aperturaCierreTransaccional({
        esApertura: false, cajaId: otraCajaId, monto: 0, usuarioId: admin.id, cajaDescripcion: "TEST-TPASADO-2",
      });
    });

    let aperturaId;
    test("crea el turno cerrado con sus fechas y lo registra en correccioncaja", async () => {
      const r = await crear(admin, body());
      assert.equal(r.status, 201, JSON.stringify(r.body));
      aperturaId = r.body.data.aperturaId;
      creados.push(aperturaId);
      const filas = await q(
        `SELECT RegistroDiarioCajaId AS id, TipoGastoId AS t, RegistroDiarioCajaMonto AS m,
                RegistroDiarioCajaFecha AS f, UsuarioId AS u, CajaId AS c
         FROM registrodiariocaja WHERE RegistroDiarioCajaId IN (?, ?) ORDER BY 1`,
        [aperturaId, r.body.data.cierreId]
      );
      assert.equal(filas.length, 2);
      assert.deepEqual(filas.map((x) => Number(x.t)), [2, 1]);
      assert.deepEqual(filas.map((x) => Number(x.m)), [50000, 110000]);
      assert.equal(filas[0].u, admin.id);
      assert.equal(Number(filas[0].c), cajaId);
      const f = (x) => new Date(x.f);
      assert.equal(f(filas[0]).getHours(), 8);
      assert.equal(f(filas[1]).getHours(), 12);
      const corr = await q(
        "SELECT CorreccionCajaEntidad AS e, CorreccionCajaAccion AS a, CorreccionCajaMotivo AS mo FROM correccioncaja WHERE AperturaId = ?",
        [aperturaId]
      );
      assert.equal(corr.length, 1);
      assert.equal(corr[0].e, "TURNO");
      assert.equal(corr[0].a, "CREAR");
      assert.equal(corr[0].mo, "No se abrió la caja de la cantina");
      // No toca el cajón de hoy.
      const c = await q("SELECT CajaMonto AS m FROM caja WHERE CajaId = ?", [cajaId]);
      assert.equal(Number(c[0].m), 0);
    });

    test("otro turno que se superpone en la misma caja: 409", async () => {
      const r = await crear(admin, body({ horaApertura: "11:00", horaCierre: "15:00" }));
      assert.equal(r.status, 409);
      assert.match(r.body.message, /superpone/i);
    });

    test("se superpone con un turno largo que abrió días antes: 409", async () => {
      const p = (n) => String(n).padStart(2, "0");
      const local = (d) =>
        `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:00`;
      const hace4 = new Date();
      hace4.setDate(hace4.getDate() - 4);
      hace4.setHours(8, 0, 0, 0);
      const ayer20 = new Date();
      ayer20.setDate(ayer20.getDate() - 1);
      ayer20.setHours(20, 0, 0, 0);
      const ids = [];
      for (const [fecha, tipo] of [[hace4, 2], [ayer20, 1]]) {
        const ins = await q(
          `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
             TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId)
           VALUES (?, ?, ?, 2, 'TEST turno largo', 0, ?)`,
          [cajaId, local(fecha), tipo, otro]
        );
        ids.push(ins.insertId);
      }
      try {
        const r = await crear(admin, body({ horaApertura: "14:00", horaCierre: "16:00" }));
        assert.equal(r.status, 409, JSON.stringify(r.body));
        assert.match(r.body.message, /superpone/i);
      } finally {
        for (const id of ids) await q("DELETE FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?", [id]);
      }
    });

    test("se le carga un egreso con la corrección existente y el ticket cuadra", async () => {
      const e = await llamar(ctrl.cargarEgreso, {
        user: admin,
        params: { aperturaId },
        body: {
          motivo: "Carga del día sin caja",
          TipoGastoGrupoId: grupoEgreso,
          RegistroDiarioCajaMonto: 40000,
          RegistroDiarioCajaDetalle: "TEST hielo",
        },
      });
      assert.equal(e.status, 201, JSON.stringify(e.body));
      const t = await llamar(ctrl.getTicket, { user: admin, params: { aperturaId } });
      assert.equal(t.status, 200);
      // esperado 50.000 - 40.000 = 10.000; declarado 110.000 → sobran 100.000.
      assert.equal(t.body.diferenciaActual, -100000);
      // Sin cierre real esa noche, "al cerrar" es la actual.
      assert.equal(t.body.diferenciaAlCerrar, -100000);
    });

    test("después de crearlo, la caja se puede abrir normalmente", async () => {
      await Registro.aperturaCierreTransaccional({
        esApertura: true, cajaId, monto: 0, usuarioId: otro, cajaDescripcion: "TEST-TPASADO",
      });
      const estado = await Registro.getEstadoAperturaPorUsuario(otro);
      assert.ok(estado.aperturaId > estado.cierreId);
      await Registro.aperturaCierreTransaccional({
        esApertura: false, cajaId, monto: 0, usuarioId: otro, cajaDescripcion: "TEST-TPASADO",
      });
    });
  }
);
