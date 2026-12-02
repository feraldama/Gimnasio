// Reportes de gerencia "Socios para recuperar" e "Ingresos por plan" contra
// la base: qué cliente entra en la lista y qué pago suma en qué plan.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/*.test.js
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { todayLocalISO, addDaysLocal } = require("../../utils/dateUtils");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

// Ingresos por plan: año en el futuro para no cruzarse con datos reales.
const ANIO = 2096;

describe(
  "reportes de gerencia",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ctrl, tableroCtrl;
    const planes = [];
    const clientes = [];

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    const llamar = (fn, query) =>
      new Promise((resolve, reject) => {
        const res = {
          json: resolve,
          status: (code) => ({
            json: (body) =>
              reject(new Error(`respondió ${code}: ${JSON.stringify(body)}`)),
          }),
        };
        Promise.resolve(fn({ query }, res)).catch(reject);
      });

    async function nuevoPlan(nombre, activo = 1, precio = 100000) {
      const r = await q(
        `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
         VALUES (?, 30, ?, ?, 'MENSUAL')`,
        [`TEST-GER ${nombre}`, precio, activo]
      );
      planes.push(r.insertId);
      return r.insertId;
    }

    async function nuevoCliente(nombre, telefono = "") {
      const r = await q(
        `INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo, ClienteTelefono)
         VALUES ('', ?, 'MI', ?)`,
        [`TEST-GER ${nombre}`, telefono]
      );
      clientes.push(r.insertId);
      return r.insertId;
    }

    async function suscribir(clienteId, planId, inicio, fin, estado = "A") {
      const r = await q(
        `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
            SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
         VALUES (?, ?, ?, ?, ?, 0)`,
        [clienteId, planId, inicio, fin, estado]
      );
      return r.insertId;
    }

    const pagar = (suscripcionId, fecha, monto) =>
      q(
        `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
         VALUES (?, ?, 'CO', ?, 'test')`,
        [suscripcionId, monto, fecha]
      );

    const limpiar = async () => {
      for (const c of clientes) {
        await q(
          `DELETE FROM pago WHERE SuscripcionId IN
             (SELECT SuscripcionId FROM suscripcion WHERE ClienteId = ?)`,
          [c]
        );
        await q("DELETE FROM suscripcion WHERE ClienteId = ?", [c]);
      }
    };

    before(async () => {
      db = require("../../config/db");
      ctrl = require("../../controllers/reportes.controller");
      tableroCtrl = require("../../controllers/tablero.controller");
    });

    after(async () => {
      if (!db) return;
      try {
        await limpiar();
        for (const c of clientes) {
          await q("DELETE FROM clientes WHERE ClienteId = ?", [c]);
        }
        for (const p of planes) {
          await q("DELETE FROM plan WHERE PlanId = ?", [p]);
        }
      } finally {
        await db.end();
      }
    });

    beforeEach(limpiar);

    // ---------------------------------------------------------------
    // Socios para recuperar
    // ---------------------------------------------------------------
    describe("socios para recuperar", () => {
      const hoy = todayLocalISO();
      const hace = (n) => addDaysLocal(hoy, -n);

      /** Filas del reporte que son de clientes de este test. */
      const pedir = async (query = {}) => {
        const r = await llamar(ctrl.gimnasioSociosRecuperar, query);
        return {
          ...r,
          mios: r.data.filter((f) => clientes.includes(f.clienteId)),
        };
      };

      test("entra quien venció dentro del rango y no renovó", async () => {
        const plan = await nuevoPlan("rec-a");
        const c = await nuevoCliente("vencido", "0981123456");
        await suscribir(c, plan, hace(40), hace(10));
        const r = await pedir();
        assert.equal(r.mios.length, 1);
        const f = r.mios[0];
        assert.equal(f.diasSinPlan, 10);
        assert.equal(f.fechaVencimiento, hace(10));
        assert.equal(f.telefono, "0981123456");
        assert.equal(f.whatsapp, "595981123456");
        assert.equal(f.planNombre, "TEST-GER rec-a");
      });

      test("sin celular válido no hay WhatsApp", async () => {
        const plan = await nuevoPlan("rec-wa");
        const c = await nuevoCliente("linea baja", "021123456");
        await suscribir(c, plan, hace(40), hace(10));
        const r = await pedir();
        assert.equal(r.mios[0].whatsapp, null);
      });

      test("no entra quien ya renovó (tiene plan vigente o futuro)", async () => {
        const plan = await nuevoPlan("rec-b");
        const vigente = await nuevoCliente("vigente");
        await suscribir(vigente, plan, hace(40), hace(10));
        await suscribir(vigente, plan, hace(9), addDaysLocal(hoy, 20));
        const futuro = await nuevoCliente("futuro");
        await suscribir(futuro, plan, hace(40), hace(10));
        await suscribir(futuro, plan, addDaysLocal(hoy, 3), addDaysLocal(hoy, 33));
        const r = await pedir();
        assert.equal(r.mios.length, 0);
      });

      test("el último plan es el de la cobertura más reciente y cuenta su historial", async () => {
        const viejo = await nuevoPlan("rec-viejo");
        const ultimo = await nuevoPlan("rec-ultimo");
        const c = await nuevoCliente("historial");
        await suscribir(c, viejo, hace(100), hace(70));
        await suscribir(c, ultimo, hace(50), hace(20));
        const r = await pedir();
        assert.equal(r.mios.length, 1);
        assert.equal(r.mios[0].planNombre, "TEST-GER rec-ultimo");
        assert.equal(r.mios[0].suscripciones, 2);
      });

      test("ignora suscripciones anuladas", async () => {
        const plan = await nuevoPlan("rec-c");
        // Su única suscripción "vencida" está anulada: no es un socio que se fue.
        const anulado = await nuevoCliente("anulado");
        await suscribir(anulado, plan, hace(40), hace(10), "C");
        // Una anulada posterior no tapa una baja real.
        const tapado = await nuevoCliente("tapado");
        await suscribir(tapado, plan, hace(40), hace(10));
        await suscribir(tapado, plan, hace(9), addDaysLocal(hoy, 20), "C");
        const r = await pedir();
        assert.deepEqual(
          r.mios.map((f) => f.clienteId),
          [tapado]
        );
      });

      test("respeta el rango de días y ordena del vencimiento más reciente", async () => {
        const plan = await nuevoPlan("rec-d");
        const a = await nuevoCliente("d5");
        const b = await nuevoCliente("d15");
        const fuera = await nuevoCliente("d90");
        await suscribir(a, plan, hace(35), hace(5));
        await suscribir(b, plan, hace(45), hace(15));
        await suscribir(fuera, plan, hace(120), hace(90));
        const r = await pedir({ diasDesde: "1", diasHasta: "30" });
        assert.deepEqual(
          r.mios.map((f) => f.clienteId),
          [a, b]
        );
        assert.deepEqual(
          [r.diasDesde, r.diasHasta],
          [1, 30]
        );
      });

      test("quien vence hoy todavía no está para recuperar", async () => {
        const plan = await nuevoPlan("rec-e");
        const c = await nuevoCliente("hoy");
        await suscribir(c, plan, hace(30), hoy);
        const r = await pedir({ diasDesde: "0", diasHasta: "30" });
        assert.equal(r.mios.length, 1, "con diasDesde 0 entra");
        const r1 = await pedir();
        assert.equal(r1.mios.length, 0, "con el default (desde 1) no");
      });

      test("parámetros inválidos responden 400", async () => {
        await assert.rejects(
          pedir({ diasDesde: "30", diasHasta: "5" }),
          /respondió 400/
        );
      });
    });

    // ---------------------------------------------------------------
    // Ingresos por plan
    // ---------------------------------------------------------------
    describe("ingresos por plan", () => {
      const desde = `${ANIO}-05-01`;
      const hasta = `${ANIO}-05-31`;
      const pedir = (d = desde, h = hasta) =>
        llamar(ctrl.gimnasioIngresosPorPlan, { fechaDesde: d, fechaHasta: h });
      const fila = (r, planId) => r.planes.find((p) => p.planId === planId);

      test("suma pagos del período por plan, con suscripciones y personas distintas", async () => {
        const plan = await nuevoPlan("ing-a");
        const a = await nuevoCliente("ing-a1");
        const b = await nuevoCliente("ing-a2");
        const sa = await suscribir(a, plan, `${ANIO}-05-01`, `${ANIO}-05-31`);
        const sb = await suscribir(b, plan, `${ANIO}-05-10`, `${ANIO}-06-09`);
        await pagar(sa, `${ANIO}-05-01`, 60000);
        await pagar(sa, `${ANIO}-05-15`, 40000);
        await pagar(sb, `${ANIO}-05-10`, 100000);
        await pagar(sb, `${ANIO}-04-30`, 999999); // fuera del período
        const r = await pedir();
        const f = fila(r, plan);
        assert.equal(f.ingreso, 200000);
        assert.equal(f.suscripciones, 2);
        assert.equal(f.personas, 2);
        assert.equal(f.promedioPorPersona, 100000);
      });

      test("incluye planes activos sin ventas y excluye inactivos sin ventas", async () => {
        const activo = await nuevoPlan("ing-vacio", 1);
        const inactivo = await nuevoPlan("ing-inactivo", 0);
        const r = await pedir();
        assert.ok(fila(r, activo), "el activo sin ventas aparece");
        assert.equal(fila(r, activo).ingreso, 0);
        assert.ok(r.planesSinVentas.includes("TEST-GER ing-vacio"));
        assert.equal(fila(r, inactivo), undefined);
      });

      test("un plan inactivo con pagos en el período aparece", async () => {
        const inactivo = await nuevoPlan("ing-inact-pago", 0);
        const c = await nuevoCliente("ing-inact");
        const s = await suscribir(c, inactivo, `${ANIO}-05-01`, `${ANIO}-05-31`);
        await pagar(s, `${ANIO}-05-02`, 50000);
        const r = await pedir();
        assert.equal(fila(r, inactivo).ingreso, 50000);
      });

      test("vigentes: clientes cubiertos a la fecha hasta, sin anuladas", async () => {
        const plan = await nuevoPlan("ing-vig");
        const cubre = await nuevoCliente("ing-cubre");
        const vencio = await nuevoCliente("ing-vencio");
        const anulada = await nuevoCliente("ing-anulada");
        await suscribir(cubre, plan, `${ANIO}-05-20`, `${ANIO}-06-19`);
        await suscribir(vencio, plan, `${ANIO}-04-20`, `${ANIO}-05-19`);
        await suscribir(anulada, plan, `${ANIO}-05-20`, `${ANIO}-06-19`, "C");
        const r = await pedir();
        assert.equal(fila(r, plan).vigentes, 1);
      });

      test("personas del total son distintas aunque paguen dos planes", async () => {
        const p1 = await nuevoPlan("ing-p1");
        const p2 = await nuevoPlan("ing-p2");
        const c = await nuevoCliente("ing-dos-planes");
        const s1 = await suscribir(c, p1, `${ANIO}-05-01`, `${ANIO}-05-31`);
        const s2 = await suscribir(c, p2, `${ANIO}-05-01`, `${ANIO}-05-31`);
        await pagar(s1, `${ANIO}-05-03`, 10000);
        await pagar(s2, `${ANIO}-05-03`, 10000);
        const r = await pedir();
        assert.equal(fila(r, p1).personas, 1);
        assert.equal(fila(r, p2).personas, 1);
        assert.equal(r.totales.personas, 1);
      });

      test("el total cierra contra la línea Gimnasio del Tablero mensual", async () => {
        const plan = await nuevoPlan("ing-tablero");
        const c = await nuevoCliente("ing-tablero");
        const s = await suscribir(c, plan, `${ANIO}-05-01`, `${ANIO}-05-31`);
        const anulada = await suscribir(c, plan, `${ANIO}-05-01`, `${ANIO}-05-31`, "C");
        await pagar(s, `${ANIO}-05-05`, 70000);
        await pagar(anulada, `${ANIO}-05-06`, 30000);
        const r = await pedir();
        const tablero = await llamar(tableroCtrl.tableroMensual, {
          anio: String(ANIO),
          mes: "5",
        });
        const gimnasio = tablero.lineas.find((l) => l.clave === "GIMNASIO");
        assert.equal(r.totales.ingreso, gimnasio.monto);
        assert.equal(r.totales.ingreso, 100000);
      });

      test("fechas inválidas responden 400", async () => {
        await assert.rejects(pedir(hasta, desde), /respondió 400/);
      });
    });
  }
);
