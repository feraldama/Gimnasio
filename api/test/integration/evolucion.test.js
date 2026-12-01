// Evolución de los últimos 12 meses contra la base: cada punto de la serie
// tiene que coincidir con lo que el Tablero, Crecimiento y Meta de socios
// muestran para ese mes.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/*.test.js
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

// Año en el futuro para no cruzarse con datos reales.
const ANIO = 2095;

describe(
  "evolución de los últimos 12 meses",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, tablero, reportes;
    let planId = null;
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

    async function nuevoCliente(nombre) {
      const r = await q(
        `INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo)
         VALUES ('', ?, 'MI')`,
        [`TEST-EVO ${nombre}`]
      );
      clientes.push(r.insertId);
      return r.insertId;
    }

    async function suscribir(clienteId, inicio, fin) {
      const r = await q(
        `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
            SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
         VALUES (?, ?, ?, ?, 'A', 0)`,
        [clienteId, planId, inicio, fin]
      );
      return r.insertId;
    }

    const pagar = (suscripcionId, fecha, monto) =>
      q(
        `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
         VALUES (?, ?, 'CO', ?, 'test')`,
        [suscripcionId, monto, fecha]
      );

    before(async () => {
      db = require("../../config/db");
      tablero = require("../../controllers/tablero.controller");
      reportes = require("../../controllers/reportes.controller");
      const plan = await q(
        `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
         VALUES ('TEST-EVO', 30, 0, 1, 'MENSUAL')`
      );
      planId = plan.insertId;

      // Tres socios repartidos en marzo y abril del año de prueba.
      const a = await nuevoCliente("a");
      const b = await nuevoCliente("b");
      const c = await nuevoCliente("c");
      const sa1 = await suscribir(a, `${ANIO}-03-01`, `${ANIO}-03-31`);
      const sa2 = await suscribir(a, `${ANIO}-04-01`, `${ANIO}-04-30`);
      const sb = await suscribir(b, `${ANIO}-03-10`, `${ANIO}-04-09`);
      const sc = await suscribir(c, `${ANIO}-04-15`, `${ANIO}-05-14`);
      await pagar(sa1, `${ANIO}-03-01`, 150000);
      await pagar(sa2, `${ANIO}-04-01`, 150000);
      await pagar(sb, `${ANIO}-03-10`, 100000);
      await pagar(sb, `${ANIO}-03-20`, 50000);
      await pagar(sc, `${ANIO}-04-15`, 120000);
    });

    after(async () => {
      if (!db) return;
      try {
        for (const c of clientes) {
          await q(
            `DELETE FROM pago WHERE SuscripcionId IN
               (SELECT SuscripcionId FROM suscripcion WHERE ClienteId = ?)`,
            [c]
          );
          await q("DELETE FROM suscripcion WHERE ClienteId = ?", [c]);
          await q("DELETE FROM clientes WHERE ClienteId = ?", [c]);
        }
        if (planId) await q("DELETE FROM plan WHERE PlanId = ?", [planId]);
      } finally {
        await db.end();
      }
    });

    const pedir = (mes, anio = ANIO) =>
      llamar(tablero.evolucionMensual, { anio: String(anio), mes: String(mes) });

    test("devuelve 12 meses terminando en el pedido", async () => {
      const r = await pedir(5);
      assert.equal(r.meses.length, 12);
      assert.deepEqual(
        [r.meses[0].anio, r.meses[0].mes],
        [ANIO - 1, 6]
      );
      assert.deepEqual(
        [r.meses[11].anio, r.meses[11].mes],
        [ANIO, 5]
      );
    });

    test("cada mes coincide con Tablero, Crecimiento y Meta de socios", async () => {
      const r = await pedir(5);
      for (const m of [3, 4, 5]) {
        const punto = r.meses.find((x) => x.anio === ANIO && x.mes === m);
        const query = { anio: String(ANIO), mes: String(m) };
        const [t, c, ms] = await Promise.all([
          llamar(tablero.tableroMensual, query),
          llamar(tablero.crecimientoSocios, query),
          llamar(reportes.gimnasioMetaSocios, query),
        ]);
        const linea = (k) => t.lineas.find((l) => l.clave === k).monto;
        assert.equal(punto.ingresos.gimnasio, linea("GIMNASIO"), `gimnasio ${m}`);
        assert.equal(punto.ingresos.cancha, linea("CANCHA"), `cancha ${m}`);
        assert.equal(punto.ingresos.cantina, linea("CANTINA"), `cantina ${m}`);
        assert.equal(punto.egresos, t.egresos.monto, `egresos ${m}`);
        assert.equal(punto.activosFin, c.activosFinDeMes, `activos ${m}`);
        assert.equal(punto.altas, c.altas.cantidad, `altas ${m}`);
        assert.equal(punto.bajas, c.bajas.cantidad, `bajas ${m}`);
        assert.equal(punto.personasPagaron, ms.totalPersonas, `personas ${m}`);
      }
    });

    test("personas que pagaron e ingreso por persona del mes", async () => {
      const r = await pedir(5);
      const marzo = r.meses.find((x) => x.anio === ANIO && x.mes === 3);
      const abril = r.meses.find((x) => x.anio === ANIO && x.mes === 4);
      // Marzo: a (150.000) y b (100.000 + 50.000) → 2 personas, 300.000.
      assert.equal(marzo.personasPagaron, 2);
      assert.equal(marzo.ingresos.gimnasio, 300000);
      assert.equal(marzo.ingresoPorPersona, 150000);
      // Abril: a y c.
      assert.equal(abril.personasPagaron, 2);
      assert.equal(abril.ingresoPorPersona, 135000);
    });

    test("parámetros inválidos responden 400", async () => {
      await assert.rejects(pedir(13), /respondió 400/);
    });
  }
);
