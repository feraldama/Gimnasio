// "Perfil de los socios" contra la base: qué cliente cuenta como socio
// activo y qué datos trae.
//
// El corte del mes en curso es hoy, así que los socios de prueba tienen
// suscripciones que cubren hoy. Como otros archivos de test corren en
// paralelo y también crean socios activos hoy, NO se comparan totales del
// reporte: se miran sólo los socios y planes de este test. La suma por sexo,
// edad y plan está probada en test/perfilSocios.test.js.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/*.test.js
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { todayLocalISO, addDaysLocal } = require("../../utils/dateUtils");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "perfil de los socios",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ctrl, Suscripcion;
    const planes = [];
    const ids = {};
    let activos, reporte;
    const hoy = todayLocalISO();
    const [anio, mes] = hoy.split("-").map(Number);
    const nac30 = `${anio - 30}${hoy.slice(4)}`;

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    const pedir = (query = { anio: String(anio), mes: String(mes) }) =>
      new Promise((resolve, reject) => {
        const res = {
          json: resolve,
          status: (code) => ({
            json: (body) =>
              reject(new Error(`respondió ${code}: ${JSON.stringify(body)}`)),
          }),
        };
        Promise.resolve(ctrl.gimnasioPerfilSocios({ query }, res)).catch(reject);
      });

    async function nuevoPlan(nombre) {
      const r = await q(
        `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
         VALUES (?, 30, 0, 1, 'MENSUAL')`,
        [`TEST-PERFIL ${nombre}`]
      );
      planes.push(r.insertId);
      return r.insertId;
    }

    async function nuevoCliente(clave, sexo, nacimiento) {
      const r = await q(
        `INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo, ClienteSexo,
            ClienteFechaNacimiento, ClienteTelefono)
         VALUES ('99900' || ?, ?, 'MI', ?, ?, '0981000000')`,
        [String(Object.keys(ids).length), `TEST-PERFIL ${clave}`, sexo, nacimiento]
      );
      ids[clave] = r.insertId;
      return r.insertId;
    }

    const suscribir = (clienteId, planId, inicio, fin, estado = "A") =>
      q(
        `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
            SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
         VALUES (?, ?, ?, ?, ?, 0)`,
        [clienteId, planId, inicio, fin, estado]
      );

    const activo = (clave) => activos.find((s) => s.clienteId === ids[clave]);

    before(async () => {
      db = require("../../config/db");
      ctrl = require("../../controllers/reportes.controller");
      Suscripcion = require("../../models/suscripcion.model");

      const pa = await nuevoPlan("A");
      const pb = await nuevoPlan("B");
      const desde = addDaysLocal(hoy, -10);
      const hasta = addDaysLocal(hoy, 20);

      await suscribir(await nuevoCliente("mujer", "f", nac30), pa, desde, hasta);
      // Dos planes a la vez: una persona, con los dos planes.
      const dos = await nuevoCliente("dos planes", "m", nac30);
      await suscribir(dos, pa, desde, hasta);
      await suscribir(dos, pb, desde, hasta);
      // Sin sexo ni fecha (1900-01-01 del import).
      await suscribir(await nuevoCliente("sin datos", "", "1900-01-01"), pb, desde, hasta);
      // Fecha de nacimiento de este año: inválida.
      await suscribir(await nuevoCliente("invalida", "f", `${anio}-01-02`), pb, desde, hasta);
      // No cuentan: anulada, suspendida, vencida ayer y que empieza mañana.
      await suscribir(await nuevoCliente("anulada", "f", nac30), pa, desde, hasta, "C");
      await suscribir(await nuevoCliente("suspendida", "f", nac30), pa, desde, hasta, "S");
      await suscribir(await nuevoCliente("vencida", "f", nac30), pa,
        addDaysLocal(hoy, -40), addDaysLocal(hoy, -1));
      await suscribir(await nuevoCliente("futura", "f", nac30), pa,
        addDaysLocal(hoy, 1), addDaysLocal(hoy, 30));

      activos = await Suscripcion.sociosActivosAl(hoy);
      reporte = await pedir();
    });

    after(async () => {
      if (!db) return;
      try {
        for (const c of Object.values(ids)) {
          await q("DELETE FROM suscripcion WHERE ClienteId = ?", [c]);
          await q("DELETE FROM clientes WHERE ClienteId = ?", [c]);
        }
        for (const p of planes) await q("DELETE FROM plan WHERE PlanId = ?", [p]);
      } finally {
        await db.end();
      }
    });

    test("activos: cobertura vigente hoy, sin anuladas, suspendidas, vencidas ni futuras", () => {
      for (const c of ["mujer", "dos planes", "sin datos", "invalida"]) {
        assert.ok(activo(c), `${c} debería estar activo`);
      }
      for (const c of ["anulada", "suspendida", "vencida", "futura"]) {
        assert.equal(activo(c), undefined, `${c} no debería estar activo`);
      }
    });

    test("una fila por socio, con sus planes y sus datos", () => {
      const dos = activos.filter((s) => s.clienteId === ids["dos planes"]);
      assert.equal(dos.length, 1);
      assert.deepEqual([...dos[0].planes].sort(), ["TEST-PERFIL A", "TEST-PERFIL B"]);
      const m = activo("mujer");
      assert.equal(m.sexo, "f");
      assert.equal(m.fechaNacimiento, nac30);
      assert.equal(m.telefono, "0981000000");
      assert.equal(m.ci, "999000");
      assert.equal(m.nombre, "TEST-PERFIL mujer");
    });

    test("el reporte usa esos socios: los planes de prueba suman por sexo", () => {
      const plan = (n) => reporte.porPlan.find((x) => x.plan === `TEST-PERFIL ${n}`);
      assert.deepEqual({ ...plan("A") }, { plan: "TEST-PERFIL A", F: 1, M: 1, sinDato: 0, total: 2 });
      assert.deepEqual({ ...plan("B") }, { plan: "TEST-PERFIL B", F: 1, M: 1, sinDato: 1, total: 3 });
    });

    test("el reporte lista a corregir a los de prueba con datos mal", () => {
      const mios = reporte.aCorregir.filter((x) => Object.values(ids).includes(x.clienteId));
      assert.deepEqual(
        mios.map((x) => [x.nombre, x.problemas]),
        [
          ["TEST-PERFIL invalida", [`fecha de nacimiento inválida (02/01/${anio})`]],
          ["TEST-PERFIL sin datos", ["sin sexo", "sin fecha de nacimiento"]],
        ]
      );
    });

    test("el corte del mes en curso es hoy y el de un mes cerrado su último día", async () => {
      assert.equal(reporte.fechaCorte, hoy);
      const feb = await pedir({ anio: "2026", mes: "2" });
      assert.equal(feb.fechaCorte, "2026-02-28");
    });

    test("mes inválido responde 400", async () => {
      await assert.rejects(pedir({ anio: "2026", mes: "13" }), /respondió 400/);
    });
  }
);
