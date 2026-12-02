// Quién cancela, elimina o reactiva una suscripción o una reserva de cancha
// (tabla cambioestado, migración 030), por cada camino de la API que lo hace,
// y cómo llega a "Control de caja por usuario".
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
  "historial de cancelaciones de suscripciones y reservas",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, susCtrl, resCtrl, repCtrl;
    const U = "TEST-CE";
    const ids = { suscripciones: [], reservas: [] };
    const hoy = todayLocalISO();
    const SERIE = 990000 + Math.floor(Math.random() * 9999);

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    // Llama al controlador como Express: { status, body }.
    const llamar = (fn, req) =>
      new Promise((resolve, reject) => {
        let status = 200;
        const res = {
          status(c) {
            status = c;
            return res;
          },
          json: (body) => resolve({ status, body }),
        };
        Promise.resolve(fn({ user: { id: U }, query: {}, ...req }, res)).catch(reject);
      });

    const cambios = (entidad, id) =>
      q(
        `SELECT CambioEstadoAntes AS antes, CambioEstadoDespues AS despues,
                UsuarioId AS usuario, CambioEstadoDatos AS datos
           FROM cambioestado
          WHERE CambioEstadoEntidad = ? AND CambioEstadoEntidadId = ?
          ORDER BY CambioEstadoId`,
        [entidad, id]
      );

    async function nuevaSuscripcion(estado = "A") {
      const r = await q(
        `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
            SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
         VALUES (?, ?, ?, ?, ?, 0)`,
        [ids.cliente, ids.plan, addDaysLocal(hoy, -5), addDaysLocal(hoy, 25), estado]
      );
      ids.suscripciones.push(r.insertId);
      return r.insertId;
    }

    async function nuevaReserva(estado = "R", serie = null, dia = 3) {
      const f = addDaysLocal(hoy, dia);
      const r = await q(
        `INSERT INTO cancha_reserva (CanchaId, CanchaReservaCliente, CanchaReservaFecha,
            CanchaReservaHoraInicio, CanchaReservaHoraFin, CanchaReservaMonto,
            CanchaReservaEstado, ClienteId, CanchaReservaSerieId)
         VALUES (?, 'TEST-CE', ?, ?, ?, 150000, ?, ?, ?)`,
        [ids.cancha, f, `${f} 18:00`, `${f} 19:00`, estado, ids.cliente, serie]
      );
      ids.reservas.push(r.insertId);
      return r.insertId;
    }

    const bodySuscripcion = (extra) => ({
      ClienteId: ids.cliente,
      PlanId: ids.plan,
      SuscripcionFechaInicio: addDaysLocal(hoy, -5),
      SuscripcionFechaFin: addDaysLocal(hoy, 25),
      ...extra,
    });

    before(async () => {
      db = require("../../config/db");
      susCtrl = require("../../controllers/suscripcion.controller");
      resCtrl = require("../../controllers/canchaReserva.controller");
      repCtrl = require("../../controllers/reportes.controller");
      await q("DELETE FROM cambioestado WHERE UsuarioId = ?", [U]);
      await q("DELETE FROM usuario WHERE UsuarioId = ?", [U]);
      await q(
        `INSERT INTO usuario (UsuarioId, UsuarioContrasena, UsuarioNombre, UsuarioApellido,
            UsuarioCorreo, UsuarioIsAdmin, UsuarioEstado, LocalId)
         VALUES (?, '', 'Cancela', 'Test', '', 'N', 'I', 0)`,
        [U]
      );
      ids.cliente = (
        await q(`INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-CE SOCIO', 'MI')`)
      ).insertId;
      ids.plan = (
        await q(
          `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
           VALUES ('TEST-CE PLAN', 30, 0, 1, 'MENSUAL')`
        )
      ).insertId;
      ids.cancha = (
        await q(`INSERT INTO cancha (CanchaNombre, CanchaTarifaHora, CanchaActiva) VALUES ('TEST-CE CANCHA', 0, 1)`)
      ).insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        await q("DELETE FROM cambioestado WHERE UsuarioId = ?", [U]);
        for (const id of ids.reservas) await q("DELETE FROM cancha_reserva WHERE CanchaReservaId = ?", [id]);
        for (const id of ids.suscripciones) await q("DELETE FROM suscripcion WHERE SuscripcionId = ?", [id]);
        if (ids.cancha) await q("DELETE FROM cancha WHERE CanchaId = ?", [ids.cancha]);
        if (ids.plan) await q("DELETE FROM plan WHERE PlanId = ?", [ids.plan]);
        if (ids.cliente) await q("DELETE FROM clientes WHERE ClienteId = ?", [ids.cliente]);
        await q("DELETE FROM usuario WHERE UsuarioId = ?", [U]);
      } finally {
        await db.end();
      }
    });

    test("cancelar una suscripción guarda quién, el estado anterior y los datos", async () => {
      const id = await nuevaSuscripcion("A");
      const r = await llamar(susCtrl.update, { params: { id: String(id) }, body: bodySuscripcion({ SuscripcionEstado: "C" }) });
      assert.equal(r.status, 200);
      const c = await cambios("SUSCRIPCION", id);
      assert.equal(c.length, 1);
      assert.equal(c[0].antes, "A");
      assert.equal(c[0].despues, "C");
      assert.equal(c[0].usuario, U);
      assert.equal(c[0].datos.cliente, "TEST-CE SOCIO");
      assert.equal(c[0].datos.plan, "TEST-CE PLAN");
    });

    test("editar una suscripción cancelada (sin mandar estado) la deja cancelada", async () => {
      // Antes el formulario de edición la reactivaba sin aviso: no manda el
      // estado y la API lo recalculaba por las fechas.
      const id = await nuevaSuscripcion("C");
      const r = await llamar(susCtrl.update, {
        params: { id: String(id) },
        body: bodySuscripcion({ SuscripcionClasesRestantes: 4 }),
      });
      assert.equal(r.status, 200);
      const [fila] = await q("SELECT SuscripcionEstado AS e, SuscripcionClasesRestantes AS c FROM suscripcion WHERE SuscripcionId = ?", [id]);
      assert.equal(fila.e, "C");
      assert.equal(Number(fila.c), 4, "el resto del cambio se guarda");
      assert.equal((await cambios("SUSCRIPCION", id)).length, 0);
    });

    test("editar una suspendida también la deja suspendida", async () => {
      const id = await nuevaSuscripcion("S");
      await llamar(susCtrl.update, { params: { id: String(id) }, body: bodySuscripcion({}) });
      const [fila] = await q("SELECT SuscripcionEstado AS e FROM suscripcion WHERE SuscripcionId = ?", [id]);
      assert.equal(fila.e, "S");
    });

    test("Reactivar (estado vacío) la vuelve a calcular por fechas y queda registrado", async () => {
      const id = await nuevaSuscripcion("C");
      await llamar(susCtrl.update, { params: { id: String(id) }, body: bodySuscripcion({ SuscripcionEstado: "" }) });
      const c = await cambios("SUSCRIPCION", id);
      assert.deepEqual(c.map((x) => [x.antes, x.despues]), [["C", "A"]]);
    });

    test("editar sin cambiar el estado no registra nada", async () => {
      const id = await nuevaSuscripcion("A");
      const r = await llamar(susCtrl.update, { params: { id: String(id) }, body: bodySuscripcion({ SuscripcionClasesRestantes: 3 }) });
      assert.equal(r.status, 200);
      assert.equal((await cambios("SUSCRIPCION", id)).length, 0);
    });

    test("una vigente que al editar pasa a vencida (por fechas) no ensucia el historial", async () => {
      const id = await nuevaSuscripcion("A");
      const r = await llamar(susCtrl.update, {
        params: { id: String(id) },
        body: bodySuscripcion({
          SuscripcionFechaInicio: addDaysLocal(hoy, -60),
          SuscripcionFechaFin: addDaysLocal(hoy, -30),
        }),
      });
      assert.equal(r.status, 200);
      const [fila] = await q("SELECT SuscripcionEstado AS e FROM suscripcion WHERE SuscripcionId = ?", [id]);
      assert.equal(fila.e, "V");
      assert.equal((await cambios("SUSCRIPCION", id)).length, 0);
    });

    test("suscripción inexistente: 404 y nada registrado", async () => {
      const r = await llamar(susCtrl.update, { params: { id: "999999999" }, body: bodySuscripcion({ SuscripcionEstado: "C" }) });
      assert.equal(r.status, 404);
      assert.equal((await cambios("SUSCRIPCION", 999999999)).length, 0);
    });

    test("eliminar una suscripción guarda una foto de lo que se borró", async () => {
      const id = await nuevaSuscripcion("A");
      const r = await llamar(susCtrl.delete, { params: { id: String(id) } });
      assert.equal(r.status, 200);
      const c = await cambios("SUSCRIPCION", id);
      assert.deepEqual(c.map((x) => [x.antes, x.despues, x.usuario]), [["A", "ELIMINADA", U]]);
      assert.equal(c[0].datos.fin, addDaysLocal(hoy, 25));
    });

    test("cancelar una reserva desde el formulario (con horario)", async () => {
      const id = await nuevaReserva("R");
      const f = addDaysLocal(hoy, 3);
      const r = await llamar(resCtrl.update, {
        params: { id: String(id) },
        body: {
          CanchaId: ids.cancha,
          CanchaReservaFecha: f,
          CanchaReservaHoraInicio: `${f} 18:00`,
          CanchaReservaHoraFin: `${f} 19:00`,
          CanchaReservaEstado: "X",
        },
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const c = await cambios("RESERVA", id);
      assert.deepEqual(c.map((x) => [x.antes, x.despues, x.usuario]), [["R", "X", U]]);
      assert.equal(c[0].datos.cancha, "TEST-CE CANCHA");
      assert.equal(Number(c[0].datos.monto), 150000);
    });

    test("cancelar una reserva sin mandar el horario también queda registrado", async () => {
      const id = await nuevaReserva("R");
      await llamar(resCtrl.update, { params: { id: String(id) }, body: { CanchaReservaEstado: "X" } });
      assert.deepEqual((await cambios("RESERVA", id)).map((x) => [x.antes, x.despues]), [["R", "X"]]);
    });

    test("pasar a pagada una reserva cancelada queda como reactivación", async () => {
      const id = await nuevaReserva("X");
      await llamar(resCtrl.update, { params: { id: String(id) }, body: { CanchaReservaEstado: "P" } });
      assert.deepEqual((await cambios("RESERVA", id)).map((x) => [x.antes, x.despues]), [["X", "P"]]);
    });

    test("cambiar el monto sin tocar el estado no registra nada", async () => {
      const id = await nuevaReserva("R");
      await llamar(resCtrl.update, { params: { id: String(id) }, body: { CanchaReservaMonto: 160000 } });
      assert.equal((await cambios("RESERVA", id)).length, 0);
    });

    test("cancelar una serie registra sólo las que se cancelaron", async () => {
      const r1 = await nuevaReserva("R", SERIE, 10);
      const r2 = await nuevaReserva("P", SERIE, 17);
      const r3 = await nuevaReserva("X", SERIE, 24);
      const r = await llamar(resCtrl.cancelarSerie, { params: { serieId: String(SERIE) } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual((await cambios("RESERVA", r1)).map((x) => [x.antes, x.despues, x.usuario]), [["R", "X", U]]);
      assert.equal((await cambios("RESERVA", r2)).length, 0, "la pagada no se cancela");
      assert.equal((await cambios("RESERVA", r3)).length, 0, "la ya cancelada no cambia");
    });

    test("eliminar una reserva guarda una foto de lo que se borró", async () => {
      const id = await nuevaReserva("R");
      const r = await llamar(resCtrl.remove, { params: { id: String(id) } });
      assert.equal(r.status, 200);
      const c = await cambios("RESERVA", id);
      assert.deepEqual(c.map((x) => [x.antes, x.despues]), [["R", "ELIMINADA"]]);
      assert.equal(c[0].datos.cliente, "TEST-CE");
    });

    test("Control de caja muestra las cancelaciones de quien las hizo", async () => {
      const r = await llamar(repCtrl.cajaControlUsuarios, {
        query: { fechaDesde: addDaysLocal(hoy, -1), fechaHasta: addDaysLocal(hoy, 1) },
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const u = r.body.usuarios.find((x) => x.usuarioId === U);
      // Cancelaciones: suscripción, 2 reservas, 1 de la serie; eliminaciones: suscripción y reserva.
      assert.equal(u.cancelaciones.cantidad, 6);
      const tipos = r.body.detalle.filter((d) => d.hechoPor === U).map((d) => d.tipo.replace(/#\d+/, "#"));
      assert.ok(tipos.includes("Cancelación suscripción #"));
      assert.ok(tipos.includes("Eliminación reserva #"));
      assert.ok(tipos.includes("Reactivación suscripción # (a vigente)"));
      assert.ok(tipos.includes("Reactivación reserva # (a pagada)"));
    });
  }
);
