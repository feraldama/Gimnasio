// Aviso de suscripción duplicada (caja-correcciones-winners S6), contra la
// base: crear una suscripción del mismo plan que se superpone en fechas con
// otra no cancelada del socio responde 409 SUSCRIPCION_SUPERPUESTA, salvo que
// venga ConfirmarDuplicado: true. Vale para el alta de Suscripciones y para
// los cobros que crean la suscripción (pago único y lote).
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/suscripcionSuperpuesta.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "aviso de suscripción duplicada",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, susCtrl, pagoCtrl;
    const user = { id: "test-supdup", isAdmin: "S" };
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
      await fn({ user, query: {}, params: {}, ...req }, res);
      return { status, body };
    };
    const cuenta = async (sql, params) => Number((await q(sql, params))[0].n);
    const suscripcionesDelSocio = () =>
      cuenta("SELECT COUNT(*) AS n FROM suscripcion WHERE ClienteId = ?", [ids.cliente]);

    // Vigente del 2026-12-09 al 2027-01-08 (como la de Lujan).
    const altaBody = (extra = {}) => ({
      ClienteId: ids.cliente,
      PlanId: ids.plan,
      SuscripcionFechaInicio: "2026-12-09",
      SuscripcionFechaFin: "2027-01-08",
      ...extra,
    });

    before(async () => {
      db = require("../../config/db");
      susCtrl = require("../../controllers/suscripcion.controller");
      pagoCtrl = require("../../controllers/pago.controller");
      ids.cliente = (
        await q(`INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-SUPDUP', 'MI')`)
      ).insertId;
      ids.plan = (
        await q(
          `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
           VALUES ('TEST-SUPDUP', 30, 150000, 1, 'MENSUAL')`
        )
      ).insertId;
      ids.otroPlan = (
        await q(
          `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
           VALUES ('TEST-SUPDUP-2', 30, 150000, 1, 'MENSUAL')`
        )
      ).insertId;
      ids.existente = (
        await q(
          `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
              SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
           VALUES (?, ?, '2026-12-09', '2027-01-08', 'A', 0)`,
          [ids.cliente, ids.plan]
        )
      ).insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        if (ids.cliente) {
          await q(
            "DELETE FROM registrodiariocaja WHERE PagoId IN (SELECT p.PagoId FROM pago p JOIN suscripcion s ON s.SuscripcionId = p.SuscripcionId WHERE s.ClienteId = ?)",
            [ids.cliente]
          );
          await q(
            "DELETE FROM pago WHERE SuscripcionId IN (SELECT SuscripcionId FROM suscripcion WHERE ClienteId = ?)",
            [ids.cliente]
          );
          await q("DELETE FROM suscripcion WHERE ClienteId = ?", [ids.cliente]);
          await q("DELETE FROM clientes WHERE ClienteId = ?", [ids.cliente]);
        }
        for (const p of [ids.plan, ids.otroPlan]) {
          if (p) await q("DELETE FROM plan WHERE PlanId = ?", [p]);
        }
      } finally {
        await db.end();
      }
    });

    test("alta superpuesta del mismo plan: 409 con el aviso y no crea nada", async () => {
      const antes = await suscripcionesDelSocio();
      const r = await llamar(susCtrl.create, { body: altaBody({ SuscripcionFechaInicio: "2026-12-20", SuscripcionFechaFin: "2027-01-19" }) });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.code, "SUSCRIPCION_SUPERPUESTA");
      assert.match(r.body.message, /TEST-SUPDUP/);
      assert.match(r.body.message, /08\/01\/2027/);
      assert.equal(r.body.existente.SuscripcionId, ids.existente);
      assert.equal(await suscripcionesDelSocio(), antes);
    });

    test("con ConfirmarDuplicado: true se crea", async () => {
      const antes = await suscripcionesDelSocio();
      const r = await llamar(susCtrl.create, { body: altaBody({ ConfirmarDuplicado: true }) });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(await suscripcionesDelSocio(), antes + 1);
      await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [r.body.data.SuscripcionId]);
    });

    test("una renovación que empieza el día que vence la anterior no avisa", async () => {
      const r = await llamar(susCtrl.create, { body: altaBody({ SuscripcionFechaInicio: "2027-01-08", SuscripcionFechaFin: "2027-02-07" }) });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [r.body.data.SuscripcionId]);
    });

    test("otro plan, o una suscripción cancelada, no avisan", async () => {
      const r1 = await llamar(susCtrl.create, { body: altaBody({ PlanId: ids.otroPlan }) });
      assert.equal(r1.status, 201, JSON.stringify(r1.body));
      await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [r1.body.data.SuscripcionId]);
      await q("UPDATE suscripcion SET SuscripcionEstado = 'C' WHERE SuscripcionId = ?", [ids.existente]);
      try {
        const r2 = await llamar(susCtrl.create, { body: altaBody() });
        assert.equal(r2.status, 201, JSON.stringify(r2.body));
        await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [r2.body.data.SuscripcionId]);
      } finally {
        await q("UPDATE suscripcion SET SuscripcionEstado = 'A' WHERE SuscripcionId = ?", [ids.existente]);
      }
    });

    test("cobro con suscripción nueva superpuesta: 409 y no crea ni suscripción ni pago", async () => {
      const antes = await suscripcionesDelSocio();
      const r = await llamar(pagoCtrl.create, {
        body: { ...altaBody(), PagoMonto: 150000, PagoTipo: "CO" },
      });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.code, "SUSCRIPCION_SUPERPUESTA");
      assert.equal(await suscripcionesDelSocio(), antes);
    });

    test("cobro en lote con suscripción nueva superpuesta: 409", async () => {
      const antes = await suscripcionesDelSocio();
      const r = await llamar(pagoCtrl.createLote, {
        body: {
          ...altaBody(),
          pagos: [
            { PagoMonto: 100000, PagoTipo: "CO" },
            { PagoMonto: 50000, PagoTipo: "TR" },
          ],
        },
      });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.code, "SUSCRIPCION_SUPERPUESTA");
      assert.equal(await suscripcionesDelSocio(), antes);
    });

    test("cobro confirmado: crea la suscripción y el pago", async () => {
      const antes = await suscripcionesDelSocio();
      const r = await llamar(pagoCtrl.create, {
        body: { ...altaBody(), PagoMonto: 150000, PagoTipo: "TR", ConfirmarDuplicado: true },
      });
      assert.ok(r.status >= 200 && r.status < 300, JSON.stringify(r.body));
      assert.equal(await suscripcionesDelSocio(), antes + 1);
    });
  }
);
