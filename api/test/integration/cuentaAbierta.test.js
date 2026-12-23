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
    let db, ctrl, ventaCtrl, corrCtrl, Cuenta;
    // Cajero del local 1 (no admin) y admin sin local.
    const cajero = { id: "test-ctaab-cajero", isAdmin: "N", local: 1 };
    const admin = { id: "test-ctaab-admin", isAdmin: "S", local: 0 };
    // Cajero del otro local (S8).
    const cajero2 = { id: "test-ctaab-cajero2", isAdmin: "N", local: 2 };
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
      ventaCtrl = require("../../controllers/venta.controller");
      Cuenta = require("../../models/cuentaAbierta.model");
      corrCtrl = require("../../controllers/correccion.controller");
      await limpiar();
      for (const u of [cajero, admin, cajero2]) {
        await q(
          `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
             UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado, LocalId)
           VALUES (?, 'TEST', 'CTAAB', ?, 'x', ?, 'A', ?)`,
          [u.id, `${u.id}@x.local`, u.isAdmin, u.local]
        );
      }
      ids.producto = (
        await q(
          `INSERT INTO producto (ProductoNombre, ProductoPrecioVenta, ProductoPrecioUnitario,
              ProductoServicio, ProductoCantidadCaja)
           VALUES ('TEST-CTAAB GRIP', 240000, 20000, 0, 12)`
        )
      ).insertId;
      ids.cliente = (
        await q(`INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-CTAAB', 'MI')`)
      ).insertId;
      ids.caja = (await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-CTAAB', 0)`)).insertId;
    });

    async function limpiar() {
      await q(
        `DELETE FROM cuentaabiertaitem WHERE CuentaAbiertaId IN
           (SELECT CuentaAbiertaId FROM cuentaabierta WHERE CuentaAbiertaNombre LIKE 'TEST-CTAAB%')`
      );
      await q("DELETE FROM cuentaabierta WHERE CuentaAbiertaNombre LIKE 'TEST-CTAAB%'");
      // Ventas que hicieron los cajeros de prueba al cobrar, con su crédito y caja.
      const ventas = `SELECT VentaId FROM venta WHERE VentaUsuario IN ('${cajero.id}', '${cajero2.id}', '${admin.id}')`;
      await q(`DELETE FROM ventacreditopago WHERE VentaCreditoId IN
                 (SELECT VentaCreditoId FROM ventacredito WHERE VentaId IN (${ventas}))`);
      await q(`DELETE FROM ventacredito WHERE VentaId IN (${ventas})`);
      await q(`DELETE FROM ventaproducto WHERE VentaId IN (${ventas})`);
      await q(`DELETE FROM venta WHERE VentaId IN (${ventas})`);
      await q("DELETE FROM registrodiariocaja WHERE CajaId IN (SELECT CajaId FROM caja WHERE CajaDescripcion = 'TEST-CTAAB')");
      await q("DELETE FROM caja WHERE CajaDescripcion = 'TEST-CTAAB'");
      await q("DELETE FROM combo WHERE ComboDescripcion LIKE 'TEST-CTAAB%'");
      await q("DELETE FROM productoalmacen WHERE ProductoId IN (SELECT ProductoId FROM producto WHERE ProductoNombre LIKE 'TEST-CTAAB%')");
      await q("DELETE FROM producto WHERE ProductoNombre LIKE 'TEST-CTAAB%'");
      await q("DELETE FROM clientes WHERE ClienteNombre = 'TEST-CTAAB'");
      await q("DELETE FROM correccioncaja WHERE UsuarioId IN (?, ?, ?)", [cajero.id, admin.id, cajero2.id]);
      await q("DELETE FROM usuario WHERE UsuarioId IN (?, ?, ?)", [cajero.id, admin.id, cajero2.id]);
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

    test("S2: anotar con precio por unidad del producto (como el POS) o editado; queda quién anotó", async () => {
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

    test("S14: anotar devuelve la línea creada, aunque otro anote a la vez", async () => {
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB Deshacer" })).body.data.CuentaAbiertaId;
      for (let vuelta = 0; vuelta < 5; vuelta++) {
        const [a, b] = await Promise.all([
          anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1, Precio: 1000 + vuelta }),
          anotar(admin, id, { ProductoId: ids.producto, Cantidad: 2, Precio: 2000 + vuelta }),
        ]);
        for (const [r, user, cant] of [[a, cajero, 1], [b, admin, 2]]) {
          assert.equal(r.status, 201);
          assert.ok(Number.isInteger(r.body.itemId) && r.body.itemId > 0);
          const linea = r.body.data.items.find((i) => i.CuentaAbiertaItemId === r.body.itemId);
          assert.ok(linea, "la línea devuelta está en la cuenta");
          assert.equal(linea.UsuarioId, user.id);
          assert.equal(linea.CuentaAbiertaItemCantidad, cant);
        }
      }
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

    // ---- Cobro por el POS (/venta/confirmar con CuentaAbiertaId) ----

    // Cuenta del local 1 con 2 × 20.000 anotados.
    const cuentaConConsumo = async (nombre) => {
      const id = (await abrir(cajero, { Nombre: nombre })).body.data.CuentaAbiertaId;
      await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 2 });
      return id;
    };
    // Líneas vigentes de la cuenta: lo que el POS cargó al carrito.
    const lineasVigentes = async (cuentaId) =>
      (
        await q(
          `SELECT CuentaAbiertaItemId AS id FROM cuentaabiertaitem
            WHERE CuentaAbiertaId = ? AND CuentaAbiertaItemAnulado = 'N'`,
          // Ids inválidos o fuera del integer: ninguna línea.
          [Number(cuentaId) > 0 && Number(cuentaId) <= 2147483647 ? Number(cuentaId) : 0]
        )
      ).map((r) => r.id);
    // Lo que manda el POS: los productos de la cuenta, el pago y las líneas de
    // la cuenta que cargó (por defecto, las vigentes en este momento).
    const confirmar = async (
      cuentaId,
      { clienteId = 1, pagos = { Efectivo: 40000 }, local = 1, items, usuario = cajero } = {}
    ) => {
      const cargadas = items !== undefined ? items : await lineasVigentes(cuentaId);
      return llamar(ventaCtrl.confirmar, {
        user: { id: usuario.id, isAdmin: usuario.isAdmin },
        body: {
          AlmacenOrigenId: local,
          ClienteId: clienteId,
          CajaId: ids.caja,
          UsuarioId: usuario.id,
          VentaPagoTipo: "E",
          Pagos: pagos,
          Productos: [
            { ProductoId: ids.producto, VentaProductoCantidad: 2, ProductoUnidad: "U", VentaProductoPrecioTotal: 40000 },
          ],
          ...(cuentaId === undefined
            ? {}
            : { CuentaAbiertaId: cuentaId, ...(cargadas === null ? {} : { CuentaAbiertaItems: cargadas }) }),
        },
      });
    };
    const ventasDeLaCaja = async () =>
      Number((await q("SELECT COUNT(*)::int AS n FROM venta v WHERE v.VentaUsuario = ?", [cajero.id]))[0].n);
    const estadoDe = async (id) =>
      (await q("SELECT * FROM cuentaabierta WHERE CuentaAbiertaId = ?", [id]))[0];

    test("S4: cobrar cierra la cuenta con la venta, en la misma operación", async () => {
      const id = await cuentaConConsumo("TEST-CTAAB Cobro");
      const r = await confirmar(id);
      assert.equal(r.status, 201);
      const ventaId = r.body.data.VentaId;
      assert.equal(r.body.data.VentaTipo, "CO");
      assert.equal(r.body.data.Total, 40000);
      const c = await estadoDe(id);
      assert.equal(c.CuentaAbiertaEstado, "C");
      assert.equal(c.VentaId, ventaId);
      assert.equal(c.ClienteId, 1);
      assert.equal(c.CuentaAbiertaUsuarioCierre, cajero.id);
      assert.ok(c.CuentaAbiertaCierre);
      const v = await q("SELECT Total, VentaEntrega FROM venta WHERE VentaId = ?", [ventaId]);
      assert.equal(Number(v[0].Total), 40000);
    });

    test("S4: una cuenta no se cobra dos veces (ni a la vez)", async () => {
      const id = await cuentaConConsumo("TEST-CTAAB Doble");
      const antes = await ventasDeLaCaja();
      const [a, b] = await Promise.all([confirmar(id), confirmar(id)]);
      assert.deepEqual([a.status, b.status].sort(), [201, 409], `${a.body.message} | ${b.body.message}`);
      assert.equal(await ventasDeLaCaja(), antes + 1);
      const otraVez = await confirmar(id);
      assert.equal(otraVez.status, 409);
      assert.equal(await ventasDeLaCaja(), antes + 1);
    });

    test("S4: cuenta de otro local, anulada o inexistente: no se crea la venta", async () => {
      const id = await cuentaConConsumo("TEST-CTAAB OtroLocal");
      const antes = await ventasDeLaCaja();
      const otro = await confirmar(id, { local: 2 });
      assert.equal(otro.status, 400);
      assert.equal(otro.body.message, "La cuenta es de otro local");
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "A");

      await llamar(ctrl.anular, req(cajero, { params: { id }, body: { Motivo: "error de carga" } }));
      assert.equal((await confirmar(id)).status, 409);
      assert.equal((await confirmar(2147483000)).status, 404);
      assert.equal((await confirmar("abc")).status, 400);
      // Fuera del rango del integer: 400 propio, no el error de la base.
      const enorme = await confirmar(99999999999);
      assert.equal(enorme.status, 400);
      assert.equal(enorme.body.message, "Cuenta abierta inválida");
      assert.equal((await llamar(ctrl.obtener, req(cajero, { params: { id: 99999999999 } }))).status, 400);
      assert.equal(await ventasDeLaCaja(), antes);
    });

    test("S5: pasar a su cuenta exige cliente registrado y deja el crédito", async () => {
      const id = await cuentaConConsumo("TEST-CTAAB Credito");
      const antes = await ventasDeLaCaja();
      const sinNombre = await confirmar(id, { clienteId: 1, pagos: { CuentaCliente: 40000 } });
      assert.equal(sinNombre.status, 400);
      assert.match(sinNombre.body.message, /no puede ser SIN NOMBRE/);
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "A");
      assert.equal(await ventasDeLaCaja(), antes);

      const r = await confirmar(id, { clienteId: ids.cliente, pagos: { CuentaCliente: 40000 } });
      assert.equal(r.status, 201, r.body.message);
      assert.equal(r.body.data.VentaTipo, "CR");
      const c = await estadoDe(id);
      assert.equal(c.CuentaAbiertaEstado, "R");
      assert.equal(c.ClienteId, ids.cliente);
      assert.equal(c.VentaId, r.body.data.VentaId);
      const cred = await q("SELECT COUNT(*)::int AS n FROM ventacredito WHERE VentaId = ?", [r.body.data.VentaId]);
      assert.equal(cred[0].n, 1);
    });

    test("venta sin CuentaAbiertaId: igual que antes", async () => {
      const antes = await ventasDeLaCaja();
      const r = await confirmar(undefined);
      assert.equal(r.status, 201);
      assert.equal(r.body.data.VentaTipo, "CO");
      assert.equal(await ventasDeLaCaja(), antes + 1);
      const ligadas = await q("SELECT COUNT(*)::int AS n FROM cuentaabierta WHERE VentaId = ?", [r.body.data.VentaId]);
      assert.equal(ligadas[0].n, 0);
    });

    test("S7: si alguien anota o quita después de cargarla, el cobro se rechaza", async () => {
      const id = await cuentaConConsumo("TEST-CTAAB Cambio");
      const cargadas = await lineasVigentes(id);
      const antes = await ventasDeLaCaja();

      // Otro cajero anota una cerveza mientras se cobra.
      const nuevo = (await anotar(admin, id, { ProductoId: ids.producto, Cantidad: 1, Precio: 8000 })).body.data;
      let r = await confirmar(id, { items: cargadas });
      assert.equal(r.status, 409);
      assert.match(r.body.message, /La cuenta cambió desde que la cargaste/);
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "A");
      assert.equal(await ventasDeLaCaja(), antes);

      // Y si se quita una línea que estaba cargada.
      const recargadas = await lineasVigentes(id);
      const quitar = nuevo.items.find((i) => i.CuentaAbiertaItemPrecio === 8000).CuentaAbiertaItemId;
      await llamar(ctrl.quitarItem, req(admin, { params: { id, itemId: quitar } }));
      r = await confirmar(id, { items: recargadas });
      assert.equal(r.status, 409);
      assert.equal(await ventasDeLaCaja(), antes);

      // Sin la lista de líneas cargadas no se cobra.
      r = await confirmar(id, { items: null });
      assert.equal(r.status, 400);
      assert.equal(await ventasDeLaCaja(), antes);

      // Recargada (la misma lista, en otro orden también vale): se cobra.
      r = await confirmar(id, { items: [...(await lineasVigentes(id))].reverse() });
      assert.equal(r.status, 201);
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "C");
    });

    test("S8: un cajero no ve ni cambia cuentas de otro local", async () => {
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB Ajena" })).body.data.CuentaAbiertaId;
      const c = (await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1 })).body.data;
      const itemId = c.items[0].CuentaAbiertaItemId;
      const ajeno = (fn, opts) => llamar(fn, req(cajero2, opts));

      const intentos = [
        await ajeno(ctrl.obtener, { params: { id } }),
        await ajeno(ctrl.agregarItem, { params: { id }, body: { ProductoId: ids.producto, Cantidad: 1 } }),
        await ajeno(ctrl.quitarItem, { params: { id, itemId } }),
        await ajeno(ctrl.actualizar, { params: { id }, body: { Nombre: "TEST-CTAAB Robada" } }),
        await ajeno(ctrl.anular, { params: { id }, body: { Motivo: "no es mía" } }),
      ];
      for (const r of intentos) {
        assert.equal(r.status, 403);
        assert.equal(r.body.message, "La cuenta es de otro local");
      }
      // Nada cambió.
      const d = (await llamar(ctrl.obtener, req(cajero, { params: { id } }))).body.data;
      assert.equal(d.CuentaAbiertaNombre, "TEST-CTAAB Ajena");
      assert.equal(d.CuentaAbiertaEstado, "A");
      assert.deepEqual(d.items.map((i) => i.CuentaAbiertaItemAnulado), ["N"]);
      // El admin sí puede.
      assert.equal((await llamar(ctrl.obtener, req(admin, { params: { id } }))).status, 200);
    });

    test("S8: un cajero tampoco cobra una cuenta de otro local, aunque mande ese local", async () => {
      const id = await cuentaConConsumo("TEST-CTAAB CobroAjeno");
      const antes = await ventasDeLaCaja();
      const r = await confirmar(id, { usuario: cajero2, local: 1 });
      assert.equal(r.status, 403);
      assert.equal(r.body.message, "La cuenta es de otro local");
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "A");
      assert.equal(await ventasDeLaCaja(), antes);
      const ventasCajero2 = await q("SELECT COUNT(*)::int AS n FROM venta WHERE VentaUsuario = ?", [cajero2.id]);
      assert.equal(Number(ventasCajero2[0].n), 0);
      // El admin (sin límite de local) sí la cobra.
      const r2 = await confirmar(id, { usuario: admin, local: 1 });
      assert.equal(r2.status, 201, r2.body.message);
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "C");
    });

    test("S13: anular la venta de una cuenta la reabre para cobrarla de nuevo", async () => {
      const anular = (ventaId) =>
        llamar(ventaCtrl.delete, { user: { id: admin.id, isAdmin: "S" }, params: { id: String(ventaId) } });
      // Cobrada en efectivo.
      const id = await cuentaConConsumo("TEST-CTAAB Reabrir");
      const lineas = await lineasVigentes(id);
      const v = await confirmar(id);
      assert.equal(v.status, 201, v.body.message);
      const ventaId = v.body.data.VentaId;
      const r = await anular(ventaId);
      assert.equal(r.status, 200, r.body.message);
      const c = await estadoDe(id);
      assert.equal(c.CuentaAbiertaEstado, "A");
      assert.equal(c.VentaId, null);
      assert.equal(c.CuentaAbiertaCierre, null);
      assert.equal(c.CuentaAbiertaUsuarioCierre, null);
      assert.equal(c.ClienteId, null, "el SIN NOMBRE del cobro se quita");
      assert.deepEqual(await lineasVigentes(id), lineas);
      // Queda registrado en la corrección de caja.
      const corr = await q(
        `SELECT CorreccionCajaDespues AS d FROM correccioncaja
          WHERE CorreccionCajaEntidad = 'VENTA' AND CorreccionCajaEntidadId = ? AND CorreccionCajaAccion = 'ANULAR'`,
        [ventaId]
      );
      assert.equal(corr.length, 1);
      const despues = typeof corr[0].d === "string" ? JSON.parse(corr[0].d) : corr[0].d;
      assert.deepEqual(despues.cuentasReabiertas, [id]);
      // Se vuelve a cobrar, ahora a crédito, y anular esa también la reabre.
      const v2 = await confirmar(id, { clienteId: ids.cliente, pagos: { CuentaCliente: 40000 } });
      assert.equal(v2.status, 201, v2.body.message);
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "R");
      assert.equal((await anular(v2.body.data.VentaId)).status, 200);
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "A");
      assert.equal((await estadoDe(id)).ClienteId, ids.cliente, "el cliente elegido se mantiene");
      // Anular una venta sin cuenta sigue igual y no toca ninguna cuenta.
      const suelta = await confirmar(undefined);
      assert.equal(suelta.status, 201, suelta.body.message);
      const dePrueba = () =>
        q("SELECT CuentaAbiertaId, CuentaAbiertaEstado FROM cuentaabierta WHERE CuentaAbiertaNombre LIKE 'TEST-CTAAB%' ORDER BY 1");
      const antes = await dePrueba();
      assert.equal((await anular(suelta.body.data.VentaId)).status, 200);
      assert.deepEqual(await dePrueba(), antes);
    });

    test("S13: anular desde Correcciones también la reabre; sin cuenta, la respuesta no cambia", async () => {
      const anularCorr = (ventaId) =>
        llamar(corrCtrl.anularVenta, req(admin, { params: { id: String(ventaId) }, body: { motivo: "TEST-CTAAB motivo" } }));
      const id = await cuentaConConsumo("TEST-CTAAB ReabrirCorr");
      const v = await confirmar(id);
      assert.equal(v.status, 201, v.body.message);
      const r = await anularCorr(v.body.data.VentaId);
      assert.equal(r.status, 200, r.body.message);
      assert.deepEqual(r.body.data.cuentasReabiertas, [id]);
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "A");
      const otra = await confirmar(id);
      assert.equal(otra.status, 201, otra.body.message);
      assert.equal((await estadoDe(id)).CuentaAbiertaEstado, "C");

      const suelta = await confirmar(undefined);
      assert.equal(suelta.status, 201, suelta.body.message);
      const r2 = await anularCorr(suelta.body.data.VentaId);
      assert.equal(r2.status, 200, r2.body.message);
      assert.deepEqual(Object.keys(r2.body.data), ["correccionId", "turno", "movimientos"]);
    });

    test("S11: productos frecuentes del local (ventas y cuentas de 30 días, sin lo quitado)", async () => {
      const frec = (
        await q(
          `INSERT INTO producto (ProductoNombre, ProductoPrecioVenta, ProductoPrecioUnitario,
              ProductoServicio, ProductoCantidadCaja, LocalId)
           VALUES ('TEST-CTAAB FREC', 9000, 9000, 0, 1, 0)`
        )
      ).insertId;
      const cuentaEn = async (local, nombre) =>
        (
          await q(
            `INSERT INTO cuentaabierta (CuentaAbiertaNombre, LocalId, UsuarioId) VALUES (?, ?, ?)`,
            [nombre, local, cajero.id]
          )
        ).insertId;
      const lineas = (cuentaId, n, { anulado = "N", diasAtras = 0 } = {}) =>
        q(
          `INSERT INTO cuentaabiertaitem (CuentaAbiertaId, ProductoId, CuentaAbiertaItemCantidad,
              CuentaAbiertaItemPrecio, UsuarioId, CuentaAbiertaItemAnulado, CuentaAbiertaItemFecha)
           SELECT ?, ?, 1, 9000, ?, ?, NOW() - (? || ' days')::interval FROM generate_series(1, ?)`,
          [cuentaId, frec, cajero.id, anulado, String(diasAtras), n]
        );
      // Local 2: 100 líneas, lo más usado de ese local.
      await lineas(await cuentaEn(2, "TEST-CTAAB Frec2"), 100);
      // Local 1: 3 vigentes; 2 quitadas y 1 de hace 40 días no cuentan.
      const c1 = await cuentaEn(1, "TEST-CTAAB Frec1");
      await lineas(c1, 3);
      await lineas(c1, 2, { anulado: "S" });
      await lineas(c1, 1, { diasAtras: 40 });

      // Conteos exactos (sin depender de las ventas reales que tenga la base).
      const local2 = await Cuenta.frecuentes({ localId: 2, limite: 100000 });
      const f2 = local2.find((p) => p.ProductoId === frec);
      assert.equal(Number(f2.Veces), 100);
      assert.equal(f2.ProductoNombre, "TEST-CTAAB FREC");
      assert.equal(Number(f2.ProductoPrecioUnitario), 9000);
      const local1 = await Cuenta.frecuentes({ localId: 1, limite: 100000 });
      assert.equal(Number(local1.find((p) => p.ProductoId === frec).Veces), 3);
      const veces = local1.map((p) => Number(p.Veces));
      assert.deepEqual(veces, [...veces].sort((a, b) => b - a));

      // La API devuelve los 8 primeros del local del usuario.
      const ids8 = (lista) => lista.slice(0, 8).map((p) => p.ProductoId);
      const r2 = await llamar(ctrl.frecuentes, req(cajero2));
      assert.equal(r2.status, 200);
      assert.deepEqual(r2.body.data.map((p) => p.ProductoId), ids8(local2));
      // El cajero del local 1 recibe los de su local aunque pida el 2.
      const r1 = await llamar(ctrl.frecuentes, req(cajero, { query: { localId: 2 } }));
      assert.equal(r1.status, 200);
      assert.deepEqual(r1.body.data.map((p) => p.ProductoId), ids8(local1));
    });

    test("combo: las anotaciones sueltas del producto se cobran a precio de combo", async () => {
      // COMBO de prueba: 2 por 15.000; suelta a 8.000.
      const prod = (
        await q(
          `INSERT INTO producto (ProductoNombre, ProductoPrecioVenta, ProductoPrecioUnitario, ProductoServicio, ProductoCantidadCaja)
           VALUES ('TEST-CTAAB CERVEZA', 8000, 8000, 0, 1)`
        )
      ).insertId;
      await q(
        "INSERT INTO combo (ComboDescripcion, ProductoId, ComboCantidad, ComboPrecio) VALUES ('TEST-CTAAB COMBO', ?, 2, 15000)",
        [prod]
      );
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB Combo" })).body.data.CuentaAbiertaId;
      await anotar(cajero, id, { ProductoId: prod, Cantidad: 1 });
      const dos = (await anotar(cajero, id, { ProductoId: prod, Cantidad: 1 })).body.data;
      assert.equal(dos.total, 15000, "1 + 1 anotadas por separado = un combo");
      const tres = (await anotar(cajero, id, { ProductoId: prod, Cantidad: 1 })).body.data;
      assert.equal(tres.total, 23000, "un combo + una suelta");
      const lista = (await llamar(ctrl.listar, req(cajero))).body.data.find((c) => c.CuentaAbiertaId === id);
      assert.equal(lista.total, 23000, "la lista muestra el mismo total");
    });

    test("cuenta inexistente: 404", async () => {
      const r = await llamar(ctrl.obtener, req(cajero, { params: { id: 2147483000 } }));
      assert.equal(r.status, 404);
    });

    test("S20: las cerradas traen cómo se cobró (sin los cobros de crédito posteriores)", async () => {
      const hoy = (await q("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS d"))[0].d;
      const mixta = await cuentaConConsumo("TEST-CTAAB PAGO MIXTO");
      const v1 = await confirmar(mixta, { pagos: { Efectivo: 10000, Transferencia: 30000 } });
      assert.equal(v1.status, 201, v1.body.message);
      const credito = await cuentaConConsumo("TEST-CTAAB PAGO CREDITO");
      const v2 = await confirmar(credito, { clienteId: ids.cliente, pagos: { Efectivo: 5000, CuentaCliente: 35000 } });
      assert.equal(v2.status, 201, v2.body.message);
      // Un cobro del crédito más tarde no cambia cómo se cobró la cuenta.
      await q(
        `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId, TipoGastoGrupoId,
           RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId, VentaId)
         VALUES (?, NOW(), 2, 1, ?, 35000, ?, ?)`,
        [ids.caja, `Cobro Crédito Efectivo N°: ${v2.body.data.VentaId}`, cajero.id, v2.body.data.VentaId]
      );
      try {
        const r = await llamar(ctrl.listar, req(cajero, { query: { estado: "C,R,X", fecha: hoy } }));
        assert.equal(r.status, 200);
        const de = (id) => r.body.data.find((c) => c.CuentaAbiertaId === id);
        assert.deepEqual(de(mixta).pagos, { efectivo: 10000, pos: 0, voucher: 0, transferencia: 30000, credito: 0 });
        assert.deepEqual(de(credito).pagos, { efectivo: 5000, pos: 0, voucher: 0, transferencia: 0, credito: 35000 });
        // El detalle (obtener) dice lo mismo.
        const det = await llamar(ctrl.obtener, req(cajero, { params: { id: mixta } }));
        assert.deepEqual(det.body.data.pagos, de(mixta).pagos);
        // Las anuladas no tienen venta ni pagos.
        const anulada = r.body.data.find((c) => c.CuentaAbiertaEstado === "X");
        if (anulada) assert.equal(anulada.pagos, null);
        // Las abiertas no cambian: sin pagos.
        const abiertas = await llamar(ctrl.listar, req(cajero));
        assert.ok(abiertas.body.data.every((c) => !("pagos" in c)));
      } finally {
        await q("DELETE FROM registrodiariocaja WHERE VentaId = ? AND RegistroDiarioCajaDetalle LIKE 'Cobro Crédito%'", [
          v2.body.data.VentaId,
        ]);
      }
    });

    test("S20: cobrado es el total de la venta, aunque el carrito no coincida con lo anotado", async () => {
      const hoy = (await q("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS d"))[0].d;
      // Anotado: 1 × 5.000; en el carrito se cobró 2 × 20.000 = 40.000.
      const id = (await abrir(cajero, { Nombre: "TEST-CTAAB COBRADO DISTINTO" })).body.data.CuentaAbiertaId;
      await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 1, Precio: 5000 });
      const v = await confirmar(id, { pagos: { Efectivo: 40000 } });
      assert.equal(v.status, 201, v.body.message);
      const r = await llamar(ctrl.listar, req(cajero, { query: { estado: "C,R,X", fecha: hoy } }));
      const c = r.body.data.find((x) => x.CuentaAbiertaId === id);
      assert.equal(c.total, 5000, "lo anotado no cambia");
      assert.equal(c.cobrado, 40000);
      const det = await llamar(ctrl.obtener, req(cajero, { params: { id } }));
      assert.equal(det.body.data.cobrado, 40000);
      // Anulada: sin venta, sin cobrado.
      const anulada = r.body.data.find((x) => x.CuentaAbiertaEstado === "X");
      if (anulada) assert.equal(anulada.cobrado, null);
    });

    test("S20: corregir el medio de cobro en Corrección de caja cambia la forma de pago de la cuenta", async () => {
      const hoy = (await q("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS d"))[0].d;
      // Corrección de caja corrige movimientos de un turno: apertura del cajero antes de cobrar.
      const apertura = (
        await q(
          `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId, TipoGastoGrupoId,
             RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId)
           VALUES (?, NOW(), 2, 2, 'TEST-CTAAB apertura', 0, ?)`,
          [ids.caja, cajero.id]
        )
      ).insertId;
      try {
        const id = await cuentaConConsumo("TEST-CTAAB CAMBIO MEDIO");
        const v = await confirmar(id, { pagos: { Efectivo: 40000 } });
        assert.equal(v.status, 201, v.body.message);
        const [mov] = await q("SELECT RegistroDiarioCajaId AS rid FROM registrodiariocaja WHERE VentaId = ? AND TipoGastoId = 2", [
          v.body.data.VentaId,
        ]);
        const r = await llamar(
          corrCtrl.cambiarMedio,
          req(admin, { params: { id: String(mov.rid) }, body: { medio: "TRANSFERENCIA", motivo: "TEST-CTAAB era transferencia" } })
        );
        assert.equal(r.status, 200, r.body.message);
        const lista = await llamar(ctrl.listar, req(cajero, { query: { estado: "C,R,X", fecha: hoy } }));
        assert.deepEqual(lista.body.data.find((x) => x.CuentaAbiertaId === id).pagos, {
          efectivo: 0, pos: 0, voucher: 0, transferencia: 40000, credito: 0,
        });
      } finally {
        await q("DELETE FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?", [apertura]);
      }
    });

    test("S16 historial: cerradas de un día, las últimas primero, sólo del local", async () => {
      const dia = async (sql) => (await q(`SELECT to_char(${sql}, 'YYYY-MM-DD') AS d`))[0].d;
      const hoy = await dia("CURRENT_DATE");
      const ayer = await dia("CURRENT_DATE - 1");
      const abrirYAnular = async (nombre, motivo) => {
        const id = (await abrir(cajero, { Nombre: nombre })).body.data.CuentaAbiertaId;
        await anotar(cajero, id, { ProductoId: ids.producto, Cantidad: 2, Precio: 5000 });
        const r = await llamar(ctrl.anular, req(cajero, { params: { id }, body: { Motivo: motivo } }));
        assert.equal(r.status, 200);
        return id;
      };
      const h1 = await abrirYAnular("TEST-CTAAB HIST 1", "cargada dos veces");
      const h2 = await abrirYAnular("TEST-CTAAB HIST 2", "era de otra persona");
      const h3 = await abrirYAnular("TEST-CTAAB HIST 3", "se fue sin consumir");
      const abierta = (await abrir(cajero, { Nombre: "TEST-CTAAB HIST ABIERTA" })).body.data.CuentaAbiertaId;
      // h2 se cerró ayer; h3 después que h1.
      await q("UPDATE cuentaabierta SET CuentaAbiertaCierre = CuentaAbiertaCierre - INTERVAL '1 day' WHERE CuentaAbiertaId = ?", [h2]);
      await q("UPDATE cuentaabierta SET CuentaAbiertaCierre = CuentaAbiertaCierre + INTERVAL '1 second' WHERE CuentaAbiertaId = ?", [h3]);

      const cerradas = (user, fecha) =>
        llamar(ctrl.listar, req(user, { query: { estado: "C,R,X", fecha } }));
      const deHoy = await cerradas(cajero, hoy);
      assert.equal(deHoy.status, 200);
      const propias = deHoy.body.data.filter((c) => c.CuentaAbiertaNombre.startsWith("TEST-CTAAB HIST"));
      assert.deepEqual(propias.map((c) => c.CuentaAbiertaId), [h3, h1]);
      assert.ok(!deHoy.body.data.some((c) => c.CuentaAbiertaId === abierta));
      const c1 = propias[1];
      assert.equal(c1.CuentaAbiertaEstado, "X");
      assert.equal(c1.CuentaAbiertaMotivo, "cargada dos veces");
      assert.equal(c1.pagos, null, "anulada: sin venta ni pagos");
      assert.equal(c1.CuentaAbiertaUsuarioCierre, cajero.id);
      assert.equal(c1.total, 10000);
      assert.equal(c1.items.length, 1);
      const cierres = deHoy.body.data.map((c) => new Date(c.CuentaAbiertaCierre).getTime());
      assert.deepEqual(cierres, [...cierres].sort((a, b) => b - a));

      const deAyer = await cerradas(cajero, ayer);
      assert.ok(deAyer.body.data.some((c) => c.CuentaAbiertaId === h2));
      assert.ok(!deAyer.body.data.some((c) => c.CuentaAbiertaId === h1));

      // El cajero del otro local no las ve, aunque pida el local 1.
      const otro = await llamar(ctrl.listar, req(cajero2, { query: { estado: "C,R,X", fecha: hoy, localId: 1 } }));
      assert.equal(otro.status, 200);
      assert.ok(!otro.body.data.some((c) => c.CuentaAbiertaId === h1));

      for (const mala of ["2026-13-01", "ayer"]) {
        const r = await cerradas(cajero, mala);
        assert.equal(r.status, 400, mala);
        assert.equal(r.body.message, "Fecha inválida (AAAA-MM-DD)");
      }
      // Sin fecha, como antes: las abiertas.
      const sinFecha = await llamar(ctrl.listar, req(cajero));
      assert.ok(sinFecha.body.data.some((c) => c.CuentaAbiertaId === abierta));
      assert.ok(!sinFecha.body.data.some((c) => c.CuentaAbiertaId === h1));
    });
    test("S23: las cerradas por turno de caja, aunque el turno cruce la medianoche", async () => {
      const mov = async (user, tipo, fecha) =>
        (
          await q(
            `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId, TipoGastoGrupoId,
               RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId)
             VALUES (?, ?, ?, 2, 'TEST-CTAAB', 0, ?)`,
            [ids.caja, fecha, tipo, user.id]
          )
        ).insertId;
      const cerrada = async (user, nombre, estado, cierre) =>
        (
          await q(
            `INSERT INTO cuentaabierta (CuentaAbiertaNombre, LocalId, CuentaAbiertaEstado, CuentaAbiertaFecha,
               UsuarioId, CuentaAbiertaCierre, CuentaAbiertaUsuarioCierre)
             VALUES (?, 1, ?, ?, ?, ?, ?)`,
            [`TEST-CTAAB ${nombre}`, estado, cierre, user.id, cierre, user.id]
          )
        ).insertId;
      // Días relativos a hoy: la lista de turnos sólo mira los últimos meses.
      const dia = (n) => {
        const d = new Date(Date.now() - n * 86400000);
        const p = (x) => String(x).padStart(2, "0");
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      };
      const t1 = await mov(cajero, 2, `${dia(9)} 18:16:00`);
      const antes = await cerrada(cajero, "T sabado", "C", `${dia(9)} 23:49:00`);
      const despues = await cerrada(cajero, "T madrugada", "X", `${dia(8)} 02:35:00`);
      const deOtro = await cerrada(admin, "T de otro", "X", `${dia(8)} 02:36:00`);
      await mov(cajero, 1, `${dia(8)} 12:32:00`);
      const suelta = await cerrada(cajero, "T sin caja", "X", `${dia(8)} 12:32:30`);
      const t2 = await mov(cajero, 2, `${dia(8)} 12:33:00`);
      const domingo = await cerrada(cajero, "T domingo", "C", `${dia(8)} 19:00:00`);
      await mov(cajero, 1, `${dia(8)} 23:14:00`);

      const porTurno = async (turno, extra = {}) =>
        llamar(ctrl.listar, req(cajero, { query: { estado: "C,R,X", turno: String(turno), ...extra } }));
      const idsDe = (r) => r.body.data.map((c) => c.CuentaAbiertaId);
      assert.deepEqual(idsDe(await porTurno(t1)), [despues, antes], "las últimas primero, a los dos lados de las 12");
      assert.deepEqual(idsDe(await porTurno(t2)), [domingo]);
      const todas = [...idsDe(await porTurno(t1)), ...idsDe(await porTurno(t2))];
      assert.ok(!todas.includes(suelta) && !todas.includes(deOtro));

      // Por día sigue igual: ahí se ven todas las de esa fecha.
      const porDia = idsDe(await llamar(ctrl.listar, req(cajero, { query: { estado: "C,R,X", fecha: dia(8) } })));
      for (const id of [despues, deOtro, suelta, domingo]) assert.ok(porDia.includes(id));
      assert.ok(!porDia.includes(antes));

      const lista = await llamar(ctrl.turnos, req(cajero));
      assert.equal(lista.status, 200);
      const mios = lista.body.data.filter((t) => t.usuario === cajero.id);
      const a = mios.find((t) => t.id === t1);
      const b = mios.find((t) => t.id === t2);
      assert.equal(a.cantidad, 2);
      assert.equal(a.propio, true);
      assert.equal(new Date(a.cierre).getHours(), 12);
      assert.equal(b.cantidad, 1);
      assert.ok(mios.indexOf(b) < mios.indexOf(a), "el último turno primero");

      // El otro local no los ve.
      const otro = await llamar(ctrl.turnos, req(cajero2));
      assert.ok(!otro.body.data.some((t) => t.id === t1 || t.id === t2));
      const ajeno = await llamar(ctrl.listar, req(cajero2, { query: { estado: "C,R,X", turno: String(t1) } }));
      assert.deepEqual(ajeno.body.data, []);

      // Un turno abierto en una caja del local figura aunque no tenga cuentas.
      await q("UPDATE caja SET LocalId = 1 WHERE CajaId = ?", [ids.caja]);
      // Con fecha de mañana, para que no le toquen las que cerraron hoy los otros tests.
      const t3 = await mov(cajero, 2, `${dia(-1)} 10:00:00`);
      const abierto = (await llamar(ctrl.turnos, req(cajero))).body.data.find((t) => t.id === t3);
      assert.equal(abierto.cierre, null);
      assert.equal(abierto.cantidad, 0);

      for (const malo of ["abc", "0", "-1", "1.5"]) assert.equal((await porTurno(malo)).status, 400);
      assert.equal((await porTurno(t1, { fecha: dia(8) })).status, 400);

      await q("DELETE FROM registrodiariocaja WHERE CajaId = ? AND RegistroDiarioCajaDetalle = 'TEST-CTAAB'", [ids.caja]);
      await q("UPDATE caja SET LocalId = 0 WHERE CajaId = ?", [ids.caja]);
    });
    test("S24: el turno informa las ventas directas, sin cuenta, aparte", async () => {
      const mov = async (tipo) =>
        (
          await q(
            `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId, TipoGastoGrupoId,
               RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId)
             VALUES (?, LOCALTIMESTAMP, ?, 2, 'TEST-CTAAB', 0, ?)`,
            [ids.caja, tipo, cajero.id]
          )
        ).insertId;
      const vender = async (cuentaId, op) => {
        const r = await confirmar(cuentaId, op);
        assert.equal(r.status, 201, r.body.message);
        return r.body.data.VentaId;
      };
      const ver = async (user, turno) =>
        (await llamar(ctrl.listar, req(user, { query: { estado: "C,R,X", turno: String(turno) } }))).body;
      const nada = { cantidad: 0, total: 0, pagos: { efectivo: 0, pos: 0, voucher: 0, transferencia: 0, credito: 0 } };

      await q("UPDATE caja SET LocalId = 1 WHERE CajaId = ?", [ids.caja]);
      const t = await mov(2);
      const cuenta = await cuentaConConsumo("TEST-CTAAB Directas");
      await vender(cuenta);
      assert.deepEqual((await ver(cajero, t)).directas, nada, "la venta de una cuenta no es directa");
      await vender(undefined, { pagos: { Efectivo: 15000, Transferencia: 25000 } });
      // A crédito entera: no deja movimiento de caja, va por usuario y fecha.
      const credito = await vender(undefined, { clienteId: ids.cliente, pagos: { CuentaCliente: 40000 } });
      // El POS manda la hora de la venta; este helper no.
      await q("UPDATE venta SET VentaFecha = LOCALTIMESTAMP WHERE VentaId = ?", [credito]);
      await mov(1);
      const enCaja = { efectivo: 15000, pos: 0, voucher: 0, transferencia: 25000, credito: 40000 };
      const r = await ver(cajero, t);
      assert.deepEqual(r.data.map((x) => x.CuentaAbiertaId), [cuenta]);
      assert.deepEqual(r.directas, { cantidad: 2, total: 80000, pagos: enCaja });

      // Con la caja ya cerrada: ni a este turno ni al siguiente si no le toca.
      await vender(undefined);
      assert.equal((await ver(cajero, t)).directas.cantidad, 2);
      const t2 = await mov(2);
      await mov(1);
      assert.deepEqual((await ver(cajero, t2)).directas, nada);
      // Cargada después por corrección en el turno cerrado (AperturaRef): es de ese turno.
      const tarde = await vender(undefined);
      await q("UPDATE registrodiariocaja SET AperturaRef = ? WHERE VentaId = ?", [t2, tarde]);
      assert.equal((await ver(cajero, t2)).directas.cantidad, 1);

      // Un turno cerrado sin cuentas también figura: sus ventas directas se tienen que poder ver.
      const lista = (await llamar(ctrl.turnos, req(cajero))).body.data;
      assert.equal(lista.find((x) => x.id === t2)?.cantidad, 0);
      assert.deepEqual((await ver(cajero2, t)).directas, nada, "otro local no las ve");
      assert.equal("directas" in (await llamar(ctrl.listar, req(cajero))).body, false);

      await q("DELETE FROM registrodiariocaja WHERE CajaId = ? AND RegistroDiarioCajaDetalle = 'TEST-CTAAB'", [ids.caja]);
      await q("UPDATE caja SET LocalId = 0 WHERE CajaId = ?", [ids.caja]);
    });
  }
);
