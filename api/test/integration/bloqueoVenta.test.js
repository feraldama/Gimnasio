// Ventas simultáneas contra la base: sin bloqueo mutuo (40P01) y sin perder
// descuentos de stock.
//
// Confirmar una venta, anularla y devolver productos bloquean filas de `caja`
// y de `producto`. Si una transacción las toma en un orden y otra en el
// inverso, se esperan entre sí y Postgres aborta una con 40P01 (deadlock).
// El orden común es: la caja primero y los productos por ProductoId.
//
// Cada test frena la primera transacción en un punto elegido (una conexión
// con "pausa"), arranca la segunda y recién entonces suelta la primera, para
// que el cruce no dependa de la suerte.
//
// Requiere base: RUN_DB_TESTS=1 node --test test/integration/bloqueoVenta.test.js
// Apuntar DB_NAME a una copia, no a la base de producción.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "ventas simultáneas: bloqueos y stock",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ventaTx, ventaCtrl, compraCtrl, Correccion;
    const USUARIO = "test-bloqueo-venta";
    const ALMACEN = 1;
    const ids = {};

    const q = (sql, params) =>
      new Promise((res, rej) => db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r))));
    const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

    before(async () => {
      db = require("../../config/db");
      ventaTx = require("../../models/ventaTx");
      ventaCtrl = require("../../controllers/venta.controller");
      compraCtrl = require("../../controllers/compra.controller");
      Correccion = require("../../models/correccionCaja.model");
      await limpiar();
      await q(
        `INSERT INTO usuario (UsuarioId, UsuarioNombre, UsuarioApellido, UsuarioCorreo,
           UsuarioContrasena, UsuarioIsAdmin, UsuarioEstado, LocalId)
         VALUES (?, 'TEST', 'BLOQUEO', ?, 'x', 'S', 'A', 0)`,
        [USUARIO, `${USUARIO}@x.local`]
      );
      for (const n of ["A", "B"]) {
        ids[`producto${n}`] = (
          await q(
            `INSERT INTO producto (ProductoNombre, ProductoPrecioVenta, ProductoPrecioUnitario,
               ProductoServicio, ProductoCantidadCaja, ProductoStock, ProductoStockUnitario, ProductoPrecioPromedio)
             VALUES (?, 120000, 10000, 0, 12, 50, 0, 50000)`,
            [`TEST-BLOQUEO ${n}`]
          )
        ).insertId;
      }
      ids.cliente = (
        await q(`INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteTipo) VALUES ('', 'TEST-BLOQUEO', 'MI')`)
      ).insertId;
      ids.proveedor = (await q("SELECT MIN(ProveedorId) AS id FROM proveedor"))[0].id;
      for (const n of [1, 2]) {
        ids[`caja${n}`] = (await q(`INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES (?, 0)`, [`TEST-BLOQUEO ${n}`])).insertId;
      }
    });

    async function limpiar() {
      const ventas = `SELECT VentaId FROM venta WHERE VentaUsuario = '${USUARIO}'`;
      await q(`DELETE FROM correccioncaja WHERE UsuarioId = ?`, [USUARIO]);
      const compras = `SELECT CompraId FROM compra WHERE UsuarioId = '${USUARIO}'`;
      await q(`DELETE FROM facturacreditopago WHERE FacturaCreditoId IN (SELECT FacturaCreditoId FROM facturacredito WHERE CompraId IN (${compras}))`).catch(() => {});
      await q(`DELETE FROM facturacredito WHERE CompraId IN (${compras})`).catch(() => {});
      await q(`DELETE FROM compraproducto WHERE CompraId IN (${compras})`);
      await q(`DELETE FROM compra WHERE UsuarioId = ?`, [USUARIO]);
      await q(`DELETE FROM registrodiariocaja WHERE UsuarioId = ?`, [USUARIO]);
      await q(`DELETE FROM registrodiariocaja WHERE CajaId IN (SELECT CajaId FROM caja WHERE CajaDescripcion LIKE 'TEST-BLOQUEO%')`);
      await q(`DELETE FROM ventacreditopago WHERE VentaCreditoId IN (SELECT VentaCreditoId FROM ventacredito WHERE VentaId IN (${ventas}))`);
      await q(`DELETE FROM ventacredito WHERE VentaId IN (${ventas})`);
      await q(`DELETE FROM ventaproducto WHERE VentaId IN (${ventas})`);
      await q(`DELETE FROM venta WHERE VentaUsuario = ?`, [USUARIO]);
      await q(`DELETE FROM productoalmacen WHERE ProductoId IN (SELECT ProductoId FROM producto WHERE ProductoNombre LIKE 'TEST-BLOQUEO%')`);
      await q(`DELETE FROM producto WHERE ProductoNombre LIKE 'TEST-BLOQUEO%'`);
      await q(`DELETE FROM caja WHERE CajaDescripcion LIKE 'TEST-BLOQUEO%'`);
      await q(`DELETE FROM clientes WHERE ClienteNombre = 'TEST-BLOQUEO'`);
      await q(`DELETE FROM usuario WHERE UsuarioId = ?`, [USUARIO]);
    }

    after(async () => {
      await limpiar();
      await db.end();
    });

    const linea = (productoId, cantidad, unidad = "C") => ({
      ProductoId: productoId,
      VentaProductoCantidad: cantidad,
      ProductoUnidad: unidad,
      VentaProductoPrecioTotal: cantidad * 10000,
    });
    const datosVenta = (cajaId, productos) => {
      const total = productos.reduce((a, p) => a + p.VentaProductoPrecioTotal, 0);
      return {
        ventaFecha: new Date().toISOString().slice(0, 10),
        AlmacenOrigenId: ALMACEN,
        ClienteId: ids.cliente,
        CajaId: cajaId,
        UsuarioId: USUARIO,
        VentaPagoTipo: "E",
        efectivo: total,
        banco: 0,
        cuentaCliente: 0,
        voucher: 0,
        transferencia: 0,
        Productos: productos,
      };
    };

    /** Venta confirmada y commiteada, para tener algo que anular. */
    async function ventaHecha(cajaId, productos) {
      const conn = await db.promise().getConnection();
      try {
        await conn.beginTransaction();
        const r = await ventaTx.confirmarVentaTx(conn, datosVenta(cajaId, productos));
        await conn.commit();
        return r.VentaId;
      } finally {
        conn.release();
      }
    }

    /**
     * Conexión que se frena después de la primera consulta que cumple
     * `cuando(sql)`, hasta que se llame a `soltar()`. `llego` se cumple
     * cuando se frenó.
     */
    function conPausa(conn, cuando) {
      let soltar;
      let avisar;
      const llego = new Promise((r) => (avisar = r));
      const puerta = new Promise((r) => (soltar = r));
      let frenada = false;
      const proxy = {
        async query(sql, params) {
          const r = await conn.query(sql, params);
          if (!frenada && cuando(sql)) {
            frenada = true;
            avisar();
            await puerta;
          }
          return r;
        },
      };
      return { proxy, llego, soltar };
    }

    /**
     * Corre `primera` hasta su pausa, arranca `segunda`, espera a que se
     * enganche y suelta la primera. Cada una commitea al terminar (o hace
     * rollback si falla). Devuelve los dos resultados de allSettled.
     */
    async function cruzar(cuando, primera, segunda) {
      const c1 = await db.promise().getConnection();
      const c2 = await db.promise().getConnection();
      try {
        await c1.beginTransaction();
        await c2.beginTransaction();
        const p = conPausa(c1, cuando);
        const terminar = (conn, promesa) =>
          promesa.then(
            async (r) => { await conn.commit(); return r; },
            async (e) => { await conn.rollback().catch(() => {}); throw e; }
          );
        const t1 = terminar(c1, primera(p.proxy));
        await p.llego;
        const t2 = terminar(c2, segunda(c2));
        await pausa(400);
        p.soltar();
        return await Promise.allSettled([t1, t2]);
      } finally {
        c1.release();
        c2.release();
      }
    }

    const sinError = (resultados) => {
      for (const r of resultados) {
        assert.equal(r.status, "fulfilled", r.reason && `${r.reason.code || ""} ${r.reason.message}`);
      }
    };
    const unidades = async (productoId) => {
      const [p] = await q("SELECT ProductoStock, ProductoStockUnitario FROM producto WHERE ProductoId = ?", [productoId]);
      return Number(p.ProductoStock) * 12 + Number(p.ProductoStockUnitario);
    };

    test("anular una venta mientras se confirma otra de la misma caja y producto: las dos terminan", async () => {
      const anterior = await ventaHecha(ids.caja1, [linea(ids.productoA, 1)]);
      const resultados = await cruzar(
        // La confirmación ya descontó stock y todavía no tocó la caja.
        (sql) => /UPDATE producto/i.test(sql),
        (conn) => ventaTx.confirmarVentaTx(conn, datosVenta(ids.caja1, [linea(ids.productoA, 1)])),
        (conn) => Correccion.anularVentaTx(conn, { ventaId: anterior, motivo: "Test bloqueo", usuarioId: USUARIO })
      );
      sinError(resultados);
      const [v] = await q("SELECT COUNT(*) AS n FROM venta WHERE VentaId = ?", [anterior]);
      assert.equal(Number(v.n), 0, "la venta anulada se borró");
      const [nueva] = await q("SELECT COUNT(*) AS n FROM venta WHERE VentaId = ?", [resultados[0].value.VentaId]);
      assert.equal(Number(nueva.n), 1, "la venta nueva quedó");
    });

    test("dos cajas con los mismos productos en orden inverso: las dos terminan", async () => {
      const antesA = await unidades(ids.productoA);
      const antesB = await unidades(ids.productoB);
      const resultados = await cruzar(
        (sql) => /UPDATE producto/i.test(sql),
        (conn) => ventaTx.confirmarVentaTx(conn, datosVenta(ids.caja1, [linea(ids.productoA, 1), linea(ids.productoB, 1)])),
        (conn) => ventaTx.confirmarVentaTx(conn, datosVenta(ids.caja2, [linea(ids.productoB, 1), linea(ids.productoA, 1)]))
      );
      sinError(resultados);
      assert.equal(await unidades(ids.productoA), antesA - 24, "dos cajas de A");
      assert.equal(await unidades(ids.productoB), antesB - 24, "dos cajas de B");
    });

    test("dos ventas por unidad del mismo producto a la vez: se descuentan las dos", async () => {
      const antes = await unidades(ids.productoA);
      const resultados = await cruzar(
        // La primera ya leyó el stock y todavía no lo escribió.
        (sql) => /FROM producto WHERE ProductoId/i.test(sql),
        (conn) => ventaTx.confirmarVentaTx(conn, datosVenta(ids.caja1, [linea(ids.productoA, 1, "U")])),
        (conn) => ventaTx.confirmarVentaTx(conn, datosVenta(ids.caja2, [linea(ids.productoA, 1, "U")]))
      );
      sinError(resultados);
      assert.equal(await unidades(ids.productoA), antes - 2);
    });

    test("devolver productos mientras se anula una venta de la misma caja y producto: las dos terminan", async () => {
      const anterior = await ventaHecha(ids.caja1, [linea(ids.productoA, 1)]);
      const antes = await unidades(ids.productoA);
      let devolucion;
      const resultados = await cruzar(
        // La anulación ya bloqueó la caja y todavía no devolvió el stock.
        (sql) => /FROM caja WHERE CajaId/i.test(sql),
        (conn) => Correccion.anularVentaTx(conn, { ventaId: anterior, motivo: "Test bloqueo", usuarioId: USUARIO }),
        async () => {
          let status = 200;
          const res = { status(x) { status = x; return this; }, json(b) { devolucion = { status, body: b }; return this; } };
          await ventaCtrl.devolucion(
            {
              body: {
                VentaFecha: new Date().toISOString().slice(0, 10),
                AlmacenOrigenId: ALMACEN,
                CajaId: ids.caja1,
                UsuarioId: USUARIO,
                Total2: 10000,
                Productos: [linea(ids.productoA, 1)],
              },
            },
            res
          );
          return devolucion;
        }
      );
      sinError(resultados);
      assert.ok(devolucion.status < 300, JSON.stringify(devolucion));
      assert.equal(await unidades(ids.productoA), antes + 24, "vuelven la caja anulada y la devuelta");
    });

    /** Llama a un controlador y devuelve { status, body }. */
    async function llamar(fn, req) {
      let status = 200;
      let body;
      await fn(req, { status(x) { status = x; return this; }, json(b) { body = b; return this; } });
      return { status, body };
    }

    test("cargar una compra mientras se confirma una venta de la misma caja y producto: las dos terminan", async () => {
      const antes = await unidades(ids.productoA);
      let compra;
      const resultados = await cruzar(
        // La venta ya bloqueó la caja y todavía no tocó el stock.
        (sql) => /FROM caja WHERE CajaId/i.test(sql),
        (conn) => ventaTx.confirmarVentaTx(conn, datosVenta(ids.caja1, [linea(ids.productoA, 1)])),
        async () => {
          compra = await llamar(compraCtrl.confirmar, {
            body: {
              CompraFecha: new Date().toISOString().slice(0, 10),
              CompraFactura: "990001",
              CompraTipo: "CO",
              Entregado: 50000,
              Total: 50000,
              UsuarioId: USUARIO,
              CajaId: ids.caja1,
              Productos: [{ ProductoId: ids.productoA, CompraProductoCantidad: 1, CompraProductoPrecio: 50000, AlmacenId: ALMACEN, ProveedorId: ids.proveedor }],
            },
          });
          return compra;
        }
      );
      sinError(resultados);
      assert.equal(compra.status, 201, JSON.stringify(compra.body));
      assert.equal(await unidades(ids.productoA), antes, "entra una caja y sale una");
    });
  }
);
