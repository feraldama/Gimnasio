// "Meta de socios del mes" contra la base: qué pago cuenta como persona que
// pagó y en qué semana cae.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/*.test.js
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

// Año en el futuro para no cruzarse con datos reales.
const ANIO = 2097;

describe(
  "meta de socios del mes",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ctrl;
    let planId = null;
    const clientes = [];

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    const pedir = (mes, anio = ANIO) =>
      new Promise((resolve, reject) => {
        const req = { query: { anio: String(anio), mes: String(mes) } };
        const res = {
          json: resolve,
          status: (code) => ({
            json: (body) =>
              reject(new Error(`respondió ${code}: ${JSON.stringify(body)}`)),
          }),
        };
        Promise.resolve(ctrl.gimnasioMetaSocios(req, res)).catch(reject);
      });

    async function nuevoCliente(nombre) {
      const r = await q(
        `INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo)
         VALUES ('', ?, 'MI')`,
        [`TEST-META ${nombre}`]
      );
      clientes.push(r.insertId);
      return r.insertId;
    }

    async function suscribir(clienteId, inicio, fin, estado = "A") {
      const r = await q(
        `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
            SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
         VALUES (?, ?, ?, ?, ?, 0)`,
        [clienteId, planId, inicio, fin, estado]
      );
      return r.insertId;
    }

    const pagar = (suscripcionId, fecha, monto = 100000) =>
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
      const plan = await q(
        `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
         VALUES ('TEST-META', 30, 0, 1, 'MENSUAL')`
      );
      planId = plan.insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        await limpiar();
        for (const c of clientes) {
          await q("DELETE FROM clientes WHERE ClienteId = ?", [c]);
        }
        if (planId) await q("DELETE FROM plan WHERE PlanId = ?", [planId]);
      } finally {
        await db.end();
      }
    });

    beforeEach(limpiar);

    test("una persona con varios pagos en el mes cuenta una vez, en la semana del primero", async () => {
      const c = await nuevoCliente("varios");
      const s1 = await suscribir(c, `${ANIO}-03-01`, `${ANIO}-03-31`);
      const s2 = await suscribir(c, `${ANIO}-03-10`, `${ANIO}-04-09`);
      await pagar(s1, `${ANIO}-03-09`); // S2
      await pagar(s1, `${ANIO}-03-25`); // S4
      await pagar(s2, `${ANIO}-03-10`); // S2
      const r = await pedir(3);
      assert.equal(r.totalPersonas, 1);
      assert.deepEqual(
        r.data.map((s) => s.personas),
        [0, 1, 0, 0]
      );
    });

    test("cuenta socios nuevos y renovaciones por igual", async () => {
      const nuevo = await nuevoCliente("nuevo");
      const viejo = await nuevoCliente("viejo");
      const sv1 = await suscribir(viejo, `${ANIO}-02-01`, `${ANIO}-02-28`);
      await pagar(sv1, `${ANIO}-02-01`);
      const sv2 = await suscribir(viejo, `${ANIO}-03-01`, `${ANIO}-03-31`);
      await pagar(sv2, `${ANIO}-03-02`);
      const sn = await suscribir(nuevo, `${ANIO}-03-16`, `${ANIO}-04-15`);
      await pagar(sn, `${ANIO}-03-16`);
      const r = await pedir(3);
      assert.equal(r.totalPersonas, 2);
      assert.deepEqual(
        r.data.map((s) => s.acumulado),
        [1, 1, 2, 2]
      );
    });

    test("trae el mes anterior para comparar, también de diciembre a enero", async () => {
      const c = await nuevoCliente("comparar");
      const dic = await suscribir(c, `${ANIO - 1}-12-01`, `${ANIO - 1}-12-31`);
      await pagar(dic, `${ANIO - 1}-12-09`); // S2 de diciembre
      const feb = await suscribir(c, `${ANIO}-02-01`, `${ANIO}-02-28`);
      await pagar(feb, `${ANIO}-02-20`); // S3 de febrero
      const ene = await pedir(1);
      assert.deepEqual(
        { ...ene.mesAnterior, alMismoDia: undefined },
        { anio: ANIO - 1, mes: 12, total: 1, alMismoDia: undefined }
      );
      const mar = await pedir(3);
      assert.equal(mar.mesAnterior.total, 1);
      assert.deepEqual(
        mar.data.map((s) => s.acumuladoMesAnterior),
        [0, 0, 1, 1]
      );
      // Mes futuro: todavía no hay día de corte ni ritmo ni proyección.
      assert.equal(mar.diaCorte, null);
      assert.equal(mar.mesAnterior.alMismoDia, null);
      assert.equal(mar.ritmo, null);
      assert.equal(mar.proyeccion, null);
    });

    test("cuenta por fecha de pago, no por inicio de la suscripción", async () => {
      // Suscripción de febrero que se terminó de pagar en marzo: es una
      // persona que pagó en marzo, no en febrero.
      const c = await nuevoCliente("credito");
      const s = await suscribir(c, `${ANIO}-02-20`, `${ANIO}-03-19`);
      await pagar(s, `${ANIO}-03-05`);
      const feb = await pedir(2);
      const mar = await pedir(3);
      assert.equal(feb.totalPersonas, 0);
      assert.equal(mar.totalPersonas, 1);
    });

    test("los pagos de suscripciones anuladas (estado C) no cuentan", async () => {
      const c = await nuevoCliente("anulada");
      const s = await suscribir(c, `${ANIO}-03-01`, `${ANIO}-03-31`, "C");
      await pagar(s, `${ANIO}-03-01`);
      const r = await pedir(3);
      assert.equal(r.totalPersonas, 0);
    });

    test("devuelve la meta configurada y el estado del mes", async () => {
      const Configuracion = require("../../models/configuracion.model");
      const meta = await Configuracion.getNumero("META_SOCIOS_MENSUAL", 200);
      const c = await nuevoCliente("estado");
      const s = await suscribir(c, `${ANIO}-03-01`, `${ANIO}-03-31`);
      await pagar(s, `${ANIO}-03-01`);
      const r = await pedir(3);
      assert.equal(r.meta, meta);
      // ANIO está en el futuro: el mes todavía no terminó.
      assert.equal(r.estado, meta > 1 ? "en_curso" : "cumplida");
    });

    test("un cobro de madrugada cuenta en el día de trabajo anterior", async () => {
      // pago.PagoFecha es DATE; la hora sale del movimiento de caja del cobro
      // (registrodiariocaja.PagoId), igual que en el Tablero mensual.
      const { obtenerHoraCorte } = require("../../utils/diaOperativo");
      const corte = await obtenerHoraCorte();
      const u = await q("SELECT UsuarioId FROM usuario LIMIT 1");
      const g = await q("SELECT TipoGastoGrupoId FROM tipogastogrupo LIMIT 1");
      const caja = await q(
        `INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-META', 0)`
      );
      try {
        const c = await nuevoCliente("madrugada");
        const s = await suscribir(c, `${ANIO}-03-08`, `${ANIO}-04-07`);
        const p = await pagar(s, `${ANIO}-03-08`);
        await q(
          `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
              TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto,
              UsuarioId, PagoId)
           VALUES (?, ?, 2, ?, 'TEST-META', 100000, ?, ?)`,
          [
            caja.insertId,
            `${ANIO}-03-08 01:30:00.5`,
            g[0].TipoGastoGrupoId,
            u[0].UsuarioId,
            p.insertId,
          ]
        );
        const r = await pedir(3);
        // Con corte (>1 h) el cobro de las 01:30 del día 8 es del día 7: S1.
        const esperado = corte > 1 ? [1, 0, 0, 0] : [0, 1, 0, 0];
        assert.deepEqual(
          r.data.map((x) => x.personas),
          esperado
        );
      } finally {
        await q("DELETE FROM registrodiariocaja WHERE CajaId = ?", [caja.insertId]);
        await q("DELETE FROM caja WHERE CajaId = ?", [caja.insertId]);
      }
    });

    test("mes inválido responde 400", async () => {
      await assert.rejects(pedir(13), /respondió 400/);
    });
  }
);
