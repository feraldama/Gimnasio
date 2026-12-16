// Cuentas abiertas contra la base (odd/tasks/cuentas-abiertas.md).
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/cuentaAbierta.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "cuentas abiertas",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ctrl;
    // Cajero del local 1 (no admin) y admin sin local.
    const cajero = { id: "test-ctaab-cajero", isAdmin: "N", local: 1 };
    const admin = { id: "test-ctaab-admin", isAdmin: "S", local: 0 };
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
      await fn(req, res);
      return { status, body };
    };
    const req = (user, { params = {}, body = {}, query = {} } = {}) => ({
      user: { id: user.id, isAdmin: user.isAdmin },
      params,
      body,
      query,
    });
    const abrir = async (user, body) => llamar(ctrl.crear, req(user, { body }));
    const anotar = (user, id, body) =>
      llamar(ctrl.agregarItem, req(user, { params: { id }, body }));

    before(async () => {
      db = require("../../config/db");
      ctrl = require("../../controllers/cuentaAbierta.controller");
      await limpiar();
      for (const u of [cajero, admin]) {
        await q(
          `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
             UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado, LocalId)
           VALUES (?, 'TEST', 'CTAAB', ?, 'x', ?, 'A', ?)`,
          [u.id, `${u.id}@x.local`, u.isAdmin, u.local]
        );
      }
      ids.producto = (
        await q(
          `INSERT INTO producto (ProductoNombre, ProductoPrecioVenta, ProductoServicio)
           VALUES ('TEST-CTAAB GRIP', 20000, 0)`
        )
      ).insertId;
      ids.cliente = (
        await q(`INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-CTAAB', 'MI')`)
      ).insertId;
    });

    async function limpiar() {
      await q(
        `DELETE FROM cuentaabiertaitem WHERE CuentaAbiertaId IN
           (SELECT CuentaAbiertaId FROM cuentaabierta WHERE CuentaAbiertaNombre LIKE 'TEST-CTAAB%')`
      );
      await q("DELETE FROM cuentaabierta WHERE CuentaAbiertaNombre LIKE 'TEST-CTAAB%'");
      await q("DELETE FROM producto WHERE ProductoNombre LIKE 'TEST-CTAAB%'");
      await q("DELETE FROM clientes WHERE ClienteNombre = 'TEST-CTAAB'");
      await q("DELETE FROM usuario WHERE UsuarioId IN (?, ?)", [cajero.id, admin.id]);
    }

    after(async () => {
      if (!db) return;
      try {
        await limpiar();
      } finally {
        await db.end();
      }
    });

    test("S1: abrir con nombre libre, en el local del usuario y sin cliente", async () => {
      // El cajero pide otro local: se ignora, la cuenta es de su local.
      const r = await abrir(cajero, { Nombre: "  TEST-CTAAB Nino ", LocalId: 2 });
      assert.equal(r.status, 201);
      const c = r.body.data;
      assert.equal(c.CuentaAbiertaNombre, "TEST-CTAAB Nino");
      assert.equal(c.LocalId, 1);
      assert.equal(c.CuentaAbiertaEstado, "A");
      assert.equal(c.ClienteId, null);
      assert.equal(c.UsuarioId, cajero.id);
      assert.deepEqual(c.items, []);
      assert.equal(c.total, 0);

      // Con cliente registrado.
      const r2 = await abrir(cajero, { Nombre: "TEST-CTAAB Gary", ClienteId: ids.cliente });
      assert.equal(r2.status, 201);
      assert.equal(r2.body.data.ClienteId, ids.cliente);
      assert.equal(r2.body.data.cliente_nombre, "TEST-CTAAB");
    });

    test("S1: rechaza nombre vacío, cliente inexistente y admin sin local", async () => {
      assert.equal((await abrir(cajero, { Nombre: "  " })).status, 400);
      const sinCliente = await abrir(cajero, { Nombre: "TEST-CTAAB X", ClienteId: 2147483000 });
      assert.equal(sinCliente.status, 400);
      assert.equal(sinCliente.body.message, "El cliente no existe");
      const sinLocal = await abrir(admin, { Nombre: "TEST-CTAAB X" });
      assert.equal(sinLocal.status, 400);
      assert.equal(sinLocal.body.message, "Indicá el local de la cuenta");
      const n = await q("SELECT COUNT(*)::int AS n FROM cuentaabierta WHERE CuentaAbiertaNombre = 'TEST-CTAAB X'");
      assert.equal(n[0].n, 0);
    });

    test("S2: anotar con precio del producto o editado; queda quién anotó", async () => {
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB Oscar" })).body.data.CuentaAbiertaId;
      let r = await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 2 });
      assert.equal(r.status, 201);
      r = await anotar(admin, id, { ProductoId: ids.producto, Cantidad: 1, Precio: 0 });
      r = await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1, Precio: 30000 });
      const c = r.body.data;
      assert.deepEqual(
        c.items.map((i) => [i.CuentaAbiertaItemCantidad, i.CuentaAbiertaItemPrecio, i.UsuarioId]),
        [
          [2, 20000, cajero.id],
          [1, 0, admin.id],
          [1, 30000, cajero.id],
        ]
      );
      assert.equal(c.items[0].ProductoNombre, "TEST-CTAAB GRIP");
      assert.equal(c.total, 70000);

      const malo = await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 0 });
      assert.equal(malo.status, 400);
      const sinProd = await anotar(cajero, id, { ProductoId: 2147483000, Cantidad: 1 });
      assert.equal(sinProd.status, 400);
      assert.equal(sinProd.body.message, "El producto no existe");
    });

    test("S2: quitar una línea la marca anulada, no la borra", async () => {
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB Jota" })).body.data.CuentaAbiertaId;
      await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1 });
      const c = (await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 3 })).body.data;
      const itemId = c.items[0].CuentaAbiertaItemId;

      const r = await llamar(ctrl.quitarItem, req(admin, { params: { id, itemId } }));
      assert.equal(r.status, 200);
      const quitado = r.body.data.items.find((i) => i.CuentaAbiertaItemId === itemId);
      assert.equal(quitado.CuentaAbiertaItemAnulado, "S");
      assert.equal(quitado.CuentaAbiertaItemAnuladoUsuario, admin.id);
      assert.ok(quitado.CuentaAbiertaItemAnuladoFecha);
      assert.equal(r.body.data.total, 60000);

      // Sigue en la base.
      const fila = await q("SELECT COUNT(*)::int AS n FROM cuentaabiertaitem WHERE CuentaAbiertaItemId = ?", [itemId]);
      assert.equal(fila[0].n, 1);

      const otraVez = await llamar(ctrl.quitarItem, req(admin, { params: { id, itemId } }));
      assert.equal(otraVez.status, 404);
    });

    test("S3: listar trae las abiertas del local con líneas vigentes y total", async () => {
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB Lista" })).body.data.CuentaAbiertaId;
      const c = (await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1 })).body.data;
      await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1, Precio: 5000 });
      await llamar(ctrl.quitarItem, req(cajero, { params: { id, itemId: c.items[0].CuentaAbiertaItemId } }));
      // Otra del local 2 (la abre el admin indicando el local).
      const otroLocal = (await abrir(admin, { Nombre: "TEST-CTAAB Local2", LocalId: 2 })).body.data;
      assert.equal(otroLocal.LocalId, 2);

      const r = await llamar(ctrl.listar, req(cajero));
      assert.equal(r.status, 200);
      const mia = r.body.data.find((x) => x.CuentaAbiertaId === id);
      assert.ok(mia);
      assert.equal(mia.items.length, 1);
      assert.equal(mia.total, 5000);
      assert.ok(r.body.data.every((x) => x.LocalId === 1 && x.CuentaAbiertaEstado === "A"));
      assert.ok(!r.body.data.some((x) => x.CuentaAbiertaId === otroLocal.CuentaAbiertaId));

      // El cajero no puede pedir otro local.
      const forzado = await llamar(ctrl.listar, req(cajero, { query: { localId: 2 } }));
      assert.ok(!forzado.body.data.some((x) => x.CuentaAbiertaId === otroLocal.CuentaAbiertaId));
      // El admin sí.
      const delAdmin = await llamar(ctrl.listar, req(admin, { query: { localId: 2 } }));
      assert.ok(delAdmin.body.data.some((x) => x.CuentaAbiertaId === otroLocal.CuentaAbiertaId));
      assert.equal((await llamar(ctrl.listar, req(cajero, { query: { estado: "Z" } }))).status, 400);
    });

    test("editar nombre y cliente de una cuenta abierta", async () => {
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB Ariel" })).body.data.CuentaAbiertaId;
      const r = await llamar(
        ctrl.actualizar,
        req(cajero, { params: { id }, body: { Nombre: "TEST-CTAAB Ariel G", ClienteId: ids.cliente } })
      );
      assert.equal(r.status, 200);
      assert.equal(r.body.data.CuentaAbiertaNombre, "TEST-CTAAB Ariel G");
      assert.equal(r.body.data.ClienteId, ids.cliente);
    });

    test("S6: anular exige motivo y deja la cuenta cerrada a cambios", async () => {
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB Error" })).body.data.CuentaAbiertaId;
      await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1 });

      const sinMotivo = await llamar(ctrl.anular, req(cajero, { params: { id }, body: {} }));
      assert.equal(sinMotivo.status, 400);

      const r = await llamar(ctrl.anular, req(cajero, { params: { id }, body: { Motivo: "cargada dos veces" } }));
      assert.equal(r.status, 200);
      assert.equal(r.body.data.CuentaAbiertaEstado, "X");
      assert.equal(r.body.data.CuentaAbiertaMotivo, "cargada dos veces");
      assert.equal(r.body.data.CuentaAbiertaUsuarioCierre, cajero.id);
      assert.ok(r.body.data.CuentaAbiertaCierre);

      const despues = await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1 });
      assert.equal(despues.status, 409);
      const otraVez = await llamar(ctrl.anular, req(cajero, { params: { id }, body: { Motivo: "de nuevo" } }));
      assert.equal(otraVez.status, 409);

      const abiertas = (await llamar(ctrl.listar, req(cajero))).body.data;
      assert.ok(!abiertas.some((x) => x.CuentaAbiertaId === id));
      const anuladas = (await llamar(ctrl.listar, req(cajero, { query: { estado: "X" } }))).body.data;
      assert.ok(anuladas.some((x) => x.CuentaAbiertaId === id));
    });

    test("cuenta inexistente: 404", async () => {
      const r = await llamar(ctrl.obtener, req(cajero, { params: { id: 2147483000 } }));
      assert.equal(r.status, 404);
    });
  }
);
