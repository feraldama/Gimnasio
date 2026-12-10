// Anular un cobro de gimnasio desde Corrección de caja (caja-correcciones-winners
// S5), contra la base: quita el cobro y su movimiento, retira el efectivo del
// cajón si el turno está abierto, lo deja en correccioncaja y, si se pide,
// borra también la suscripción duplicada en la misma transacción.
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/anularCobro.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "corrección de caja: anular un cobro de gimnasio",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, Registro, ctrl;
    const admin = { id: "test-anucobro-admin", isAdmin: "S" };
    const otro = { id: "test-anucobro-otro", isAdmin: "N" };
    const ids = { suscripciones: [] };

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
    const anular = (user, pagoId, body) =>
      llamar(ctrl.anularCobro, { user, params: { id: pagoId }, body });

    // Suscripción con un cobro en efectivo de 150.000 registrado en la caja
    // abierta del admin (como lo deja el alta de suscripción).
    const nuevoCobro = async ({ conMovimiento = true, grupo = 1 } = {}) => {
      const s = (
        await q(
          `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
              SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
           VALUES (?, ?, CURRENT_DATE, CURRENT_DATE + 30, 'A', 0)`,
          [ids.cliente, ids.plan]
        )
      ).insertId;
      ids.suscripciones.push(s);
      const p = await agregarPago(s);
      if (conMovimiento) {
        await q(
          `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
              TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId, PagoId)
           VALUES (?, NOW(), 2, ?, ?, 150000, ?, ?)`,
          [ids.caja, grupo, `Cobro gimnasio #${p}`, admin.id, p]
        );
        if (grupo === 1) {
          await q("UPDATE caja SET CajaMonto = CajaMonto + 150000 WHERE CajaId = ?", [ids.caja]);
        }
      }
      return { suscripcionId: s, pagoId: p };
    };
    const agregarPago = async (suscripcionId) =>
      (
        await q(
          `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
           VALUES (?, 150000, 'CO', CURRENT_DATE, ?)`,
          [suscripcionId, admin.id]
        )
      ).insertId;
    const cuenta = async (sql, params) => Number((await q(sql, params))[0].n);
    const cajon = async () =>
      Number((await q("SELECT CajaMonto AS m FROM caja WHERE CajaId = ?", [ids.caja]))[0].m);

    before(async () => {
      db = require("../../config/db");
      Registro = require("../../models/registrodiariocaja.model");
      ctrl = require("../../controllers/correccion.controller");
      for (const u of [admin, otro]) {
        await q("DELETE FROM registrodiariocaja WHERE UsuarioId = ?", [u.id]);
        await q("DELETE FROM usuario WHERE UsuarioId = ?", [u.id]);
        await q(
          `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
             UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado)
           VALUES (?, 'TEST', 'ANUCOBRO', ?, 'x', ?, 'A')`,
          [u.id, `${u.id}@x.local`, u.isAdmin]
        );
      }
      ids.cliente = (
        await q(`INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-ANUCOBRO', 'MI')`)
      ).insertId;
      ids.plan = (
        await q(
          `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
           VALUES ('TEST-ANUCOBRO', 30, 150000, 1, 'MENSUAL')`
        )
      ).insertId;
      ids.caja = (await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-ANUCOBRO', 0)`)).insertId;
      await Registro.aperturaCierreTransaccional({
        esApertura: true, cajaId: ids.caja, monto: 0, usuarioId: admin.id, cajaDescripcion: "TEST-ANUCOBRO",
      });
    });

    after(async () => {
      if (!db) return;
      try {
        for (const u of [admin, otro]) {
          await q("DELETE FROM correccioncaja WHERE UsuarioId = ?", [u.id]);
          await q("DELETE FROM cambioestado WHERE UsuarioId = ?", [u.id]);
        }
        if (ids.caja) {
          await q("DELETE FROM registrodiariocaja WHERE CajaId = ?", [ids.caja]);
          await q("DELETE FROM caja WHERE CajaId = ?", [ids.caja]);
        }
        for (const s of ids.suscripciones) {
          await q("DELETE FROM pago WHERE SuscripcionId = ?", [s]);
          await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [s]);
        }
        if (ids.plan) await q("DELETE FROM plan WHERE PlanId = ?", [ids.plan]);
        if (ids.cliente) await q("DELETE FROM clientes WHERE ClienteId = ?", [ids.cliente]);
        for (const u of [admin, otro]) await q("DELETE FROM usuario WHERE UsuarioId = ?", [u.id]);
      } finally {
        await db.end();
      }
    });

    test("sin motivo: 400 y no toca nada", async () => {
      const { pagoId } = await nuevoCobro();
      const r = await anular(admin, pagoId, { motivo: "" });
      assert.equal(r.status, 400);
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 1);
      // Se anula para dejar el cajón como estaba.
      assert.equal((await anular(admin, pagoId, { motivo: "Limpieza del test" })).status, 200);
    });

    test("quien no es supervisor, sobre el turno de otro: 403 y no toca nada", async () => {
      const { pagoId } = await nuevoCobro();
      const r = await anular(otro, pagoId, { motivo: "Cobro duplicado", eliminarSuscripcion: true });
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 1);
      assert.equal((await anular(admin, pagoId, { motivo: "Limpieza del test" })).status, 200);
    });

    test("anula el cobro y borra la suscripción duplicada", async () => {
      const { pagoId, suscripcionId } = await nuevoCobro();
      const antes = await cajon();
      const r = await anular(admin, pagoId, { motivo: "Suscripción cargada dos veces", eliminarSuscripcion: true });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.message, "Cobro anulado y suscripción eliminada");
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 0);
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM registrodiariocaja WHERE PagoId = ?", [pagoId]), 0);
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM suscripcion WHERE SuscripcionId = ?", [suscripcionId]), 0);
      // Turno abierto y cobro en efectivo: sale del cajón.
      assert.equal(await cajon(), antes - 150000);
      const corr = await q(
        `SELECT CorreccionCajaEntidad AS e, CorreccionCajaAccion AS a, CorreccionCajaMotivo AS mo,
                CorreccionCajaDespues AS d
         FROM correccioncaja WHERE CorreccionCajaEntidadId = ? AND CorreccionCajaEntidad = 'PAGO'`,
        [pagoId]
      );
      assert.equal(corr.length, 1);
      assert.equal(corr[0].a, "ANULAR");
      assert.equal(corr[0].mo, "Suscripción cargada dos veces");
      const despues = typeof corr[0].d === "string" ? JSON.parse(corr[0].d) : corr[0].d;
      assert.equal(despues.suscripcionEliminada, suscripcionId);
      assert.equal(despues.ajusteCajon, -150000);
      // El historial de la suscripción registra quién la borró.
      assert.equal(
        await cuenta(
          "SELECT COUNT(*) AS n FROM cambioestado WHERE CambioEstadoEntidad = 'SUSCRIPCION' AND CambioEstadoEntidadId = ? AND UsuarioId = ?",
          [suscripcionId, admin.id]
        ),
        1
      );
    });

    test("sin la opción: anula el cobro y la suscripción queda", async () => {
      const { pagoId, suscripcionId } = await nuevoCobro();
      const r = await anular(admin, pagoId, { motivo: "Cobro cargado dos veces" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.message, "Cobro anulado");
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 0);
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM suscripcion WHERE SuscripcionId = ?", [suscripcionId]), 1);
    });

    test("si la suscripción tiene otros cobros: 409 y no anula nada", async () => {
      const { pagoId, suscripcionId } = await nuevoCobro();
      const otroPago = await agregarPago(suscripcionId);
      const antes = await cajon();
      const correcciones = await cuenta("SELECT COUNT(*) AS n FROM correccioncaja WHERE UsuarioId = ?", [admin.id]);
      const historial = await cuenta("SELECT COUNT(*) AS n FROM cambioestado WHERE UsuarioId = ?", [admin.id]);
      const r = await anular(admin, pagoId, { motivo: "Suscripción duplicada", eliminarSuscripcion: true });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.match(r.body.message, /otros cobros/i);
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId IN (?, ?)", [pagoId, otroPago]), 2);
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM registrodiariocaja WHERE PagoId = ?", [pagoId]), 1);
      assert.equal(await cajon(), antes);
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM correccioncaja WHERE UsuarioId = ?", [admin.id]), correcciones);
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM cambioestado WHERE UsuarioId = ?", [admin.id]), historial);
    });

    test("un cobro que no es en efectivo no toca el cajón", async () => {
      const { pagoId } = await nuevoCobro({ grupo: 4 });
      const antes = await cajon();
      const r = await anular(admin, pagoId, { motivo: "Cobro POS duplicado" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 0);
      assert.equal(await cajon(), antes);
    });

    test("eliminarSuscripcion que no es sí/no: 400 y no toca nada", async () => {
      const { pagoId } = await nuevoCobro();
      for (const valor of ["true", 1, "si"]) {
        const r = await anular(admin, pagoId, { motivo: "Cobro duplicado", eliminarSuscripcion: valor });
        assert.equal(r.status, 400, `${JSON.stringify(valor)} ${JSON.stringify(r.body)}`);
      }
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 1);
      assert.equal((await anular(admin, pagoId, { motivo: "Limpieza del test" })).status, 200);
    });

    test("un cobro que entra a la vez en la misma suscripción: 409 claro, no 500", async () => {
      const { pagoId, suscripcionId } = await nuevoCobro();
      // Otra caja cobra sobre la misma suscripción y todavía no confirmó.
      const otra = await db.promise().getConnection();
      try {
        await otra.beginTransaction();
        await otra.query(
          `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
           VALUES (?, 1000, 'TR', CURRENT_DATE, ?)`,
          [suscripcionId, admin.id]
        );
        const enCurso = anular(admin, pagoId, { motivo: "Suscripción duplicada", eliminarSuscripcion: true });
        await new Promise((r) => setTimeout(r, 300));
        await otra.commit();
        const r = await enCurso;
        assert.equal(r.status, 409, JSON.stringify(r.body));
        assert.match(r.body.message, /otros cobros/i);
        assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 1);
      } finally {
        otra.release();
      }
      assert.equal((await anular(admin, pagoId, { motivo: "Limpieza del test" })).status, 200);
    });

    test("cobro simultáneo en el orden inverso: 409, sin bloqueo mutuo", async () => {
      // Orden de un cobro: pago (bloquea la suscripción) y después la caja.
      // La anulación tiene que tomar los locks en ese mismo orden; si toma la
      // caja primero, los dos se esperan y Postgres aborta uno (40P01).
      const { pagoId, suscripcionId } = await nuevoCobro();
      const traba = await db.promise().getConnection();
      const cobroNuevo = await db.promise().getConnection();
      try {
        // Retiene la suscripción sin impedir que se inserte un pago en ella.
        await traba.beginTransaction();
        await traba.query("SELECT SuscripcionId FROM suscripcion WHERE SuscripcionId = ? FOR NO KEY UPDATE", [suscripcionId]);
        const enCurso = anular(admin, pagoId, { motivo: "Suscripción duplicada", eliminarSuscripcion: true });
        await new Promise((r) => setTimeout(r, 300));
        // Un cobro entra: pago en la suscripción y después necesita la caja.
        await cobroNuevo.beginTransaction();
        await cobroNuevo.query(
          `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
           VALUES (?, 1000, 'TR', CURRENT_DATE, ?)`,
          [suscripcionId, admin.id]
        );
        const cajaDelCobro = cobroNuevo
          .query("SELECT CajaId FROM caja WHERE CajaId = ? FOR KEY SHARE", [ids.caja])
          .then(() => cobroNuevo.commit());
        await new Promise((r) => setTimeout(r, 300));
        await traba.commit();
        await cajaDelCobro;
        const r = await enCurso;
        assert.equal(r.status, 409, JSON.stringify(r.body));
        assert.match(r.body.message, /otros cobros/i);
        assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 1);
      } finally {
        await traba.rollback().catch(() => {});
        await cobroNuevo.rollback().catch(() => {});
        traba.release();
        cobroNuevo.release();
      }
      assert.equal((await anular(admin, pagoId, { motivo: "Limpieza del test" })).status, 200);
    });

    test("un cobro sin movimiento de caja vinculado: 409", async () => {
      const { pagoId } = await nuevoCobro({ conMovimiento: false });
      const r = await anular(admin, pagoId, { motivo: "Cobro duplicado" });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(await cuenta("SELECT COUNT(*) AS n FROM pago WHERE PagoId = ?", [pagoId]), 1);
    });

    test("cobro inexistente: 404", async () => {
      const r = await anular(admin, 2000000000, { motivo: "Cobro duplicado" });
      assert.equal(r.status, 404);
    });
  }
);
