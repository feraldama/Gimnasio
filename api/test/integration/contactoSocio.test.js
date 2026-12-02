// "Socios para recuperar": quién le escribió a cada socio por WhatsApp
// (tabla contactosocio, migración 031) y cuántos de los contactados volvieron
// a pagar.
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
  "contactos con socios para recuperar",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ctrl;
    const U = "TEST-CS";
    const hoy = todayLocalISO();
    const ids = { clientes: [], suscripciones: [] };

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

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
        Promise.resolve(fn({ user: { id: U }, query: {}, params: {}, ...req }, res)).catch(reject);
      });

    const contactar = (clienteId) =>
      llamar(ctrl.gimnasioContactarSocio, { params: { clienteId: String(clienteId) } });
    const lista = () => llamar(ctrl.gimnasioSociosRecuperar, { query: { diasDesde: "1", diasHasta: "60" } });
    const fila = (r, clienteId) => r.body.data.find((f) => f.clienteId === clienteId);

    /** Socio cuyo plan venció hace `dias` días. */
    async function socioVencido(nombre, dias) {
      const c = (
        await q(
          `INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo, ClienteTelefono)
           VALUES ('', ?, 'MI', '0981123456')`,
          [`TEST-CS ${nombre}`]
        )
      ).insertId;
      ids.clientes.push(c);
      const s = (
        await q(
          `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
              SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
           VALUES (?, ?, ?, ?, 'V', 0)`,
          [c, ids.plan, addDaysLocal(hoy, -dias - 30), addDaysLocal(hoy, -dias)]
        )
      ).insertId;
      ids.suscripciones.push(s);
      return c;
    }

    before(async () => {
      db = require("../../config/db");
      ctrl = require("../../controllers/reportes.controller");
      await q("DELETE FROM usuario WHERE UsuarioId = ?", [U]);
      await q(
        `INSERT INTO usuario (UsuarioId, UsuarioContrasena, UsuarioNombre, UsuarioApellido,
            UsuarioCorreo, UsuarioIsAdmin, UsuarioEstado, LocalId)
         VALUES (?, '', 'Recepcion', 'Test', '', 'N', 'I', 0)`,
        [U]
      );
      ids.plan = (
        await q(
          `INSERT INTO plan (PlanNombre, PlanDuracion, PlanPrecio, PlanActivo, PlanModalidad)
           VALUES ('TEST-CS', 30, 0, 1, 'MENSUAL')`
        )
      ).insertId;
    });

    after(async () => {
      if (!db) return;
      try {
        for (const c of ids.clientes) {
          await q("DELETE FROM contactosocio WHERE ClienteId = ?", [c]);
          await q(
            "DELETE FROM pago WHERE SuscripcionId IN (SELECT SuscripcionId FROM suscripcion WHERE ClienteId = ?)",
            [c]
          );
          await q("DELETE FROM suscripcion WHERE ClienteId = ?", [c]);
          await q("DELETE FROM clientes WHERE ClienteId = ?", [c]);
        }
        if (ids.plan) await q("DELETE FROM plan WHERE PlanId = ?", [ids.plan]);
        await q("DELETE FROM usuario WHERE UsuarioId = ?", [U]);
      } finally {
        await db.end();
      }
    });

    test("registrar un contacto guarda quién y lo devuelve para mostrar", async () => {
      const c = await socioVencido("uno", 10);
      const r = await contactar(c);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.contacto.veces, 1);
      assert.equal(r.body.contacto.usuarioNombre, "Recepcion Test");
      const filas = await q("SELECT UsuarioId AS u FROM contactosocio WHERE ClienteId = ?", [c]);
      assert.deepEqual(filas.map((f) => f.u), [U]);
    });

    test("la lista muestra el último contacto y cuántas veces se le escribió", async () => {
      const c = await socioVencido("dos", 12);
      const antes = fila(await lista(), c);
      assert.equal(antes.contacto, null);
      await contactar(c);
      await contactar(c);
      const r = await lista();
      const f = fila(r, c);
      assert.equal(f.contacto.veces, 2);
      assert.equal(f.contacto.usuarioNombre, "Recepcion Test");
      assert.match(f.contacto.fecha, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
      assert.ok(r.body.resumen.conContacto >= 2);
    });

    test("un contacto de antes del último vencimiento no cuenta (era otra baja)", async () => {
      const c = await socioVencido("viejo", 5);
      await q(
        "INSERT INTO contactosocio (ClienteId, UsuarioId, ContactoSocioFecha) VALUES (?, ?, ?)",
        [c, U, `${addDaysLocal(hoy, -20)} 10:00`]
      );
      assert.equal(fila(await lista(), c).contacto, null);
    });

    test("seguimiento: de los contactados, cuántos volvieron a pagar después", async () => {
      const base = (await lista()).body.seguimiento;
      const vuelve = await socioVencido("vuelve", 15);
      const noVuelve = await socioVencido("no vuelve", 15);
      await contactar(vuelve);
      await contactar(noVuelve);
      // El que vuelve paga hoy, después del contacto.
      const s = (
        await q(
          `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
              SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
           VALUES (?, ?, ?, ?, 'A', 0)`,
          [vuelve, ids.plan, hoy, addDaysLocal(hoy, 30)]
        )
      ).insertId;
      ids.suscripciones.push(s);
      await q(
        `INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId)
         VALUES (?, 1000, 'CO', ?, ?)`,
        [s, hoy, U]
      );
      const r = await lista();
      assert.equal(r.body.seguimiento.dias, 30);
      assert.equal(r.body.seguimiento.contactados - base.contactados, 2);
      assert.equal(r.body.seguimiento.volvieron - base.volvieron, 1);
      // El que volvió ya no está en la lista para recuperar.
      assert.equal(fila(r, vuelve), undefined);
    });

    test("el contacto del mismo día del vencimiento cuenta (lista con 0 días)", async () => {
      const c = await socioVencido("vence hoy", 0);
      const r = await contactar(c);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.contacto.veces, 1);
      const l = await llamar(ctrl.gimnasioSociosRecuperar, { query: { diasDesde: "0", diasHasta: "60" } });
      assert.equal(fila(l, c).contacto.veces, 1);
    });

    test("si renovó antes del click: se guarda, responde 201 sin contacto para mostrar", async () => {
      const c = await socioVencido("renovo", 10);
      const s = (
        await q(
          `INSERT INTO suscripcion (ClienteId, PlanId, SuscripcionFechaInicio,
              SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
           VALUES (?, ?, ?, ?, 'A', 0)`,
          [c, ids.plan, hoy, addDaysLocal(hoy, 30)]
        )
      ).insertId;
      ids.suscripciones.push(s);
      const r = await contactar(c);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.contacto, null);
      const n = await q("SELECT COUNT(*)::int AS n FROM contactosocio WHERE ClienteId = ?", [c]);
      assert.equal(n[0].n, 1);
    });

    test("id inválido: 400", async () => {
      for (const id of ["abc", "1e3", "0x10", "0", "-5"]) {
        const r = await contactar(id);
        assert.equal(r.status, 400, id);
      }
    });

    test("cliente inexistente: 404 y nada guardado", async () => {
      const r = await contactar(999999999);
      assert.equal(r.status, 404);
      const n = await q("SELECT COUNT(*)::int AS n FROM contactosocio WHERE ClienteId = 999999999");
      assert.equal(n[0].n, 0);
    });
  }
);
