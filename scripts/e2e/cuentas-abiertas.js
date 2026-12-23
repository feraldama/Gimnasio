// E2E de Cuentas abiertas (odd/tasks/cuentas-abiertas.md) contra una copia
// local de producción, con el usuario "vendedor" (perfil VENDEDOR, local 1,
// caja 3) y sus permisos reales. Ver scripts/e2e/README.md.
//   A) abrir por la caja, anotar combo + grip + cancha a mano, quitar, detalle,
//      Cobrar en el POS en efectivo.
//   B) Pasar a su cuenta: sin cliente avisa; con cliente queda a crédito.
//   C) alguien anota mientras se cobra: el cobro se rechaza; recargada se cobra.
//   D) el carrito no coincide con lo anotado: aviso, Volver / Cobrar igual.
//   E) caja única, "Más usados", "3" + botón, "2 grip", cancha a mano, nombre
//      repetido.
//   F) Deshacer, líneas agrupadas en la tarjeta y el POS, cobrar desde Anotar.
//   G) historial de cerradas: estado, venta, forma de pago, resumen, buscador, detalle; por turno
//      (también el que cruza la medianoche) y por día.
//   H) administrador sin local: elige el local, ve, abre y anota en ese local.
//   I) cuentas de días anteriores: primero, con etiqueta "Abierta ayer" /
//      "Abierta hace N días" y el aviso arriba (no en Cerradas).
// Deja la base como estaba (ventas, caja, stock, cuentas "E2E ...").
// Uso: node scripts/e2e/cuentas-abiertas.js <dir-api> <dir-salida-capturas>
// Variables: E2E_BASE_DE_PRUEBA=1 (obligatoria: confirma que la base de
// api/.env es una copia de prueba; además DB_HOST tiene que ser local),
// E2E_FRONT (default http://localhost:3006), E2E_CHROMIUM (ruta a un Chromium;
// sin ella usa el de Playwright).
const path = require("path");
const fs = require("fs");
const API_DIR = path.resolve(process.argv[2] || "api");
const OUT = path.resolve(process.argv[3] || path.join(require("os").tmpdir(), "e2e-cuentas-abiertas"));
const req = (m) => require(path.join(API_DIR, "node_modules", m));
req("dotenv").config({ path: path.join(API_DIR, ".env") });
// El script escribe y después borra ventas y movimientos de caja: nunca contra
// producción. La base local y la de producción se llaman igual, así que se pide
// confirmarlo a mano y que el servidor de base sea esta máquina.
const HOST_DB = process.env.DB_HOST || "localhost";
if (process.env.E2E_BASE_DE_PRUEBA !== "1" || !["localhost", "127.0.0.1", "::1"].includes(HOST_DB)) {
  console.error(`No se corre: hace falta E2E_BASE_DE_PRUEBA=1 y una base local (DB_HOST=${HOST_DB}). Ver scripts/e2e/README.md.`);
  process.exit(2);
}
const jwt = req("jsonwebtoken");
const { chromium } = require("playwright");
const db = require(path.join(API_DIR, "config/db"));
const Registro = require(path.join(API_DIR, "models/registrodiariocaja.model"));
const Cuenta = require(path.join(API_DIR, "models/cuentaAbierta.model"));
const FRONT = process.env.E2E_FRONT || "http://localhost:3006";
const CAJA = 3;
const USUARIO = "vendedor";
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, p) => new Promise((res, rej) => db.query(sql, p || [], (e, r) => (e ? rej(e) : res(r))));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const ok = [];
  const chequear = (n, c) => { ok.push([n, !!c]); console.log(`${c ? "OK  " : "FALLA"} ${n}`); };

  // ---- estado previo para restaurar ----
  const maxReg = Number((await q("SELECT COALESCE(MAX(RegistroDiarioCajaId),0) AS m FROM registrodiariocaja"))[0].m);
  const maxVenta = Number((await q("SELECT COALESCE(MAX(VentaId),0) AS m FROM venta"))[0].m);
  const cajaAntes = (await q("SELECT CajaMonto AS m FROM caja WHERE CajaId = ?", [CAJA]))[0].m;
  const prods = await q("SELECT ProductoId, ProductoStock, ProductoStockUnitario FROM producto WHERE ProductoId IN (1, 7, 78)");
  const almacen = await q("SELECT ProductoId, AlmacenId, ProductoAlmacenStock, ProductoAlmacenStockUnitario FROM productoalmacen WHERE ProductoId IN (1, 7, 78)");

  let browser = null;
  let shot = async () => {};
  try {
    await Registro.aperturaCierreTransaccional({ esApertura: true, cajaId: CAJA, monto: 0, usuarioId: USUARIO, cajaDescripcion: "CAJA VENDEDOR" });

    const u = (await q("SELECT * FROM usuario WHERE UsuarioId = ?", [USUARIO]))[0];
    const user = { id: u.UsuarioId, email: u.UsuarioCorreo, nombre: u.UsuarioNombre, isAdmin: u.UsuarioIsAdmin, estado: u.UsuarioEstado, LocalId: u.LocalId };
    const permisos = {};
    for (const m of await q(
      `SELECT pm.MenuId, MAX(pm.puedeCrear) c, MAX(pm.puedeEditar) e, MAX(pm.puedeEliminar) d, MAX(pm.puedeLeer) l
         FROM perfilmenu pm JOIN usuarioperfil up ON up.PerfilId = pm.PerfilId
        WHERE up.UsuarioId = ? GROUP BY pm.MenuId`, [USUARIO]))
      permisos[m.MenuId] = { crear: !!Number(m.c), editar: !!Number(m.e), eliminar: !!Number(m.d), leer: !!Number(m.l) };
    chequear("el perfil VENDEDOR tiene CUENTASABIERTAS", permisos.CUENTASABIERTAS?.leer && permisos.CUENTASABIERTAS?.eliminar);
    const token = jwt.sign({ id: user.id, email: user.email, isAdmin: user.isAdmin, estado: user.estado, LocalId: user.LocalId }, process.env.JWT_SECRET, { expiresIn: "1h" });

    browser = await chromium.launch({
      ...(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {}),
    });
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await ctx.addInitScript(([t, us, p]) => {
      localStorage.setItem("token", t); localStorage.setItem("user", us); localStorage.setItem("permisos", p);
    }, [token, JSON.stringify(user), JSON.stringify(permisos)]);
    const p = await ctx.newPage();
    const errores = [];
    p.on("pageerror", (e) => errores.push(e.message));
    shot = (n) => p.screenshot({ path: path.join(OUT, n), fullPage: true });
    const tarjeta = (nombre) => p.locator("div.rounded-lg.border", { has: p.getByRole("button", { name: nombre, exact: true }) });
    const cuentaEnBase = async (nombre) => (await q("SELECT * FROM cuentaabierta WHERE CuentaAbiertaNombre = ?", [nombre]))[0];

    // ================= A) Cobrar =================
    await p.goto(FRONT + "/cuentas-abiertas");
    await p.getByRole("heading", { name: "Cuentas abiertas", exact: true }).waitFor();
    await pausa(300);
    chequear("al entrar, la caja tiene el foco", await p.getByLabel("Buscar o abrir cuenta").evaluate((el) => el === document.activeElement));
    // El catálogo se carga al entrar: abrir Anotar no espera a que se baje de nuevo.
    await p.waitForLoadState("networkidle");
    const catalogoLento = async (r) => { await pausa(4000); await r.continue().catch(() => {}); };
    await p.route("**/productos/all**", catalogoLento);
    await p.getByLabel("Buscar o abrir cuenta").fill("E2E Nino");
    await p.getByText("Enter: abrir la cuenta “E2E Nino”").waitFor();
    await p.getByLabel("Buscar o abrir cuenta").press("Enter");
    const modal = p.getByRole("dialog");
    await modal.getByText("Anotar en la cuenta de E2E Nino").waitFor();
    chequear("abrir cuenta abre el modal de anotar", true);

    await modal.getByRole("button", { name: /COMBO MUNICH/ }).click();
    await modal.getByText(/Anotado: 1 × COMBO MUNICH/).waitFor();
    chequear("combo anotado con un toque", true);

    const buscar = modal.getByLabel("Buscar producto");
    await buscar.fill("a");
    chequear("con el catálogo lento, los resultados salen al instante (catálogo de la página)",
      await modal.getByRole("listbox", { name: "Productos encontrados" }).waitFor({ timeout: 1500 }).then(() => true, () => false));
    await p.unroute("**/productos/all**", catalogoLento);
    await modal.getByRole("listbox", { name: "Productos encontrados" }).waitFor();
    chequear("más de 12 resultados avisa que siga escribiendo", await modal.getByText("Hay más: seguí escribiendo").isVisible());
    chequear("los resultados no flotan: se ven sin scroll y tapan los más usados",
      (await modal.getByText("Más usados").count()) === 0);
    await buscar.press("ArrowDown");
    await shot("A0-busqueda.png");
    chequear("flecha abajo marca el segundo resultado",
      (await modal.getByRole("option").nth(1).getAttribute("aria-selected")) === "true");
    await buscar.press("Escape");
    chequear("Escape borra la búsqueda sin cerrar", (await buscar.inputValue()) === "" && (await modal.isVisible()));
    const anotarFalla = (r) => (r.request().method() === "POST"
      ? r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falla de prueba" }) })
      : r.continue());
    await p.route("**/cuentas-abiertas/*/items", anotarFalla);
    await buscar.fill("2 grip");
    await pausa(300);
    await buscar.press("Enter");
    await modal.getByRole("alert").waitFor();
    chequear("si anotar falla, lo escrito vuelve a la caja", (await buscar.inputValue()) === "2 grip");
    await p.unroute("**/cuentas-abiertas/*/items", anotarFalla);
    // Si mientras tanto se escribió otra cosa, no se pisa.
    const anotarFallaLento = async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      await pausa(1500);
      await r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falla de prueba" }) });
    };
    await p.route("**/cuentas-abiertas/*/items", anotarFallaLento);
    await buscar.press("Enter");
    await buscar.fill("coca");
    await modal.getByRole("alert").waitFor();
    await pausa(300);
    chequear("si anotar falla y ya se escribió otra cosa, no se pisa", (await buscar.inputValue()) === "coca");
    await p.unroute("**/cuentas-abiertas/*/items", anotarFallaLento);
    await buscar.fill("");
    await buscar.fill("grip");
    await pausa(300);
    await modal.getByRole("option", { name: /GRIP X UNID/ }).getByRole("button", { name: "Otro precio" }).click();
    await modal.getByText("GRIP X UNID").waitFor();
    chequear("precio sugerido del grip = 20000", (await modal.getByLabel("Precio por unidad (Gs.)").inputValue()) === "20000");
    await modal.getByRole("button", { name: "Anotar", exact: true }).click();
    await modal.getByText("Anotado: 1 × GRIP X UNID").waitFor();

    await modal.getByLabel("Buscar producto").fill("cancha");
    await pausa(300);
    await modal.getByLabel("Buscar producto").press("Enter");
    const precio = modal.getByLabel("Precio por unidad (Gs.)");
    chequear("cancha sin precio sugerido", (await precio.inputValue()) === "");
    chequear("sin precio no deja anotar", await modal.getByRole("button", { name: "Anotar", exact: true }).isDisabled());
    await precio.fill("30000");
    await shot("A1-anotar.png");
    await modal.getByRole("button", { name: "Anotar", exact: true }).click();
    await modal.getByText("Anotado: 1 × CANCHA").waitFor();
    await modal.getByRole("button", { name: "Listo" }).click();

    const t = tarjeta("E2E Nino");
    chequear("tarjeta con total 65.000", (await t.getByText("65.000", { exact: true }).count()) === 1);
    await shot("A2-tarjeta.png");

    await t.getByRole("button", { name: "Quitar 1 × GRIP X UNID" }).click();
    await p.getByRole("button", { name: "Quitar", exact: true }).click();
    await pausa(800);
    chequear("quitar el grip baja el total a 45.000", (await t.getByText("45.000", { exact: true }).count()) === 1);

    await t.getByRole("button", { name: "Ver detalle" }).click();
    await p.getByRole("dialog").getByText(/Quitó vendedor/).waitFor();
    chequear("el detalle muestra la línea quitada y quién", true);
    await shot("A3-detalle.png");
    await p.getByRole("dialog").getByRole("button", { name: "Cerrar" }).click();

    await t.getByRole("button", { name: "Cobrar", exact: true }).click();
    await p.waitForURL(/\/ventas$/);
    await p.getByText("la cuenta de").first().waitFor();
    chequear("el POS muestra el aviso de cobro", (await p.getByText(/Cobrando la cuenta de/).count()) === 1);
    chequear("carrito con MUNICH y CANCHA", (await p.getByText("MUNICH ORIGINAL 3/4").count()) >= 1 && (await p.getByText("CANCHA", { exact: true }).count()) >= 1);
    await pausa(1500);
    await shot("A4-pos.png");

    await p.getByRole("button", { name: "Pagar", exact: true }).click();
    const efectivo = p.locator("#efectivo-input");
    await efectivo.click();
    await pausa(200);
    // Paga con 50.000 una cuenta de 45.000: el vuelto no es parte del cobro (G).
    await efectivo.pressSequentially("50000", { delay: 60 });
    await pausa(300);
    await shot("A5-pago.png");
    await p.getByRole("button", { name: "Facturar" }).click();
    await p.waitForURL(/\/cuentas-abiertas$/, { timeout: 10000 });
    chequear("después de cobrar vuelve a cuentas abiertas", true);
    await pausa(1000);
    chequear("la cuenta ya no está en la lista", (await p.getByRole("button", { name: "E2E Nino", exact: true }).count()) === 0);

    const a = await cuentaEnBase("E2E Nino");
    chequear("base: cuenta cobrada con venta", a.CuentaAbiertaEstado === "C" && a.VentaId > maxVenta);
    const vA = (await q("SELECT VentaTipo, Total FROM venta WHERE VentaId = ?", [a.VentaId]))[0];
    chequear("base: venta contado por 45.000", vA.VentaTipo === "CO" && Number(vA.Total) === 45000);
    const lineas = await q("SELECT ProductoId, VentaProductoCantidad c, VentaProductoPrecioTotal t FROM ventaproducto WHERE VentaId = ? ORDER BY ProductoId", [a.VentaId]);
    chequear("base: líneas = cancha 30.000 + 2 munich 15.000", JSON.stringify(lineas.map((l) => [l.ProductoId, Number(l.c), Number(l.t)])) === JSON.stringify([[1, 1, 30000], [7, 2, 15000]]));

    // ================= B) Pasar a su cuenta =================
    // Si refrescar el catálogo falla, se sigue con el que había y sin aviso.
    const catalogoFalla = (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falla de prueba" }) });
    await p.route("**/productos/all**", catalogoFalla);
    await p.getByLabel("Buscar o abrir cuenta").fill("E2E Gary");
    await p.getByRole("button", { name: "Abrir cuenta “E2E Gary”" }).click();
    const m2 = p.getByRole("dialog");
    await pausa(800);
    chequear("refresco del catálogo fallido: sin aviso de error (se usa el que había)",
      (await m2.getByText(/No se pudo cargar el catálogo|Falla de prueba|status code 500/).count()) === 0);
    await p.unroute("**/productos/all**", catalogoFalla);
    await m2.getByLabel("Buscar producto").fill("grip");
    await pausa(300);
    await m2.getByLabel("Buscar producto").press("Enter");
    await m2.getByText("Anotado: 1 × GRIP X UNID").waitFor();
    await m2.getByRole("button", { name: "Listo" }).click();

    await tarjeta("E2E Gary").getByRole("button", { name: "Pasar a su cuenta" }).click();
    await p.waitForURL(/\/ventas$/);
    await p.getByText(/Pasando a crédito la cuenta de/).waitFor();
    chequear("pasar a su cuenta abre la elección de cliente", (await p.getByPlaceholder("Buscar").count()) >= 1);
    await shot("B1-cliente.png");
    await p.locator('[aria-labelledby="cliente-modal-title"]').getByRole("button", { name: "Cerrar" }).click();

    const pagarCredito = async () => {
      await p.getByRole("button", { name: "Pagar", exact: true }).click();
      await p.locator('label:has-text("Cuenta de cliente:") + input').click();
      await pausa(300);
      await p.getByRole("button", { name: "Facturar" }).click();
    };
    await pagarCredito();
    await p.getByRole("heading", { name: "Elegí el cliente" }).waitFor();
    chequear("sin cliente avisa y no factura", (await cuentaEnBase("E2E Gary")).CuentaAbiertaEstado === "A");
    await shot("B2-aviso.png");
    await p.locator(".swal2-confirm").click();
    const mc = p.locator('[aria-labelledby="cliente-modal-title"]');
    await mc.getByLabel("Nombre").fill("MODESTO");
    await pausa(800);
    await mc.locator("tbody tr", { hasText: "MODESTO" }).first().click();
    await pausa(500);
    await pagarCredito();
    await p.waitForURL(/\/cuentas-abiertas$/, { timeout: 10000 });
    const b = await cuentaEnBase("E2E Gary");
    console.log("DEBUG cuenta B:", b.CuentaAbiertaEstado, b.ClienteId, b.VentaId);
    console.log("DEBUG venta B:", JSON.stringify((await q("SELECT VentaTipo, Total, ClienteId FROM venta WHERE VentaId = ?", [b.VentaId]))[0]));
    const cli = (await q("SELECT ClienteNombre FROM clientes WHERE ClienteId = ?", [b.ClienteId]))[0];
    chequear("base: cuenta pasada a crédito con el cliente elegido (MODESTO)", b.CuentaAbiertaEstado === "R" && Number(b.ClienteId) !== 1 && /MODESTO/.test(cli.ClienteNombre));
    const vB = (await q("SELECT VentaTipo, Total, ClienteId FROM venta WHERE VentaId = ?", [b.VentaId]))[0];
    chequear("base: venta a crédito de ese cliente por 20.000", vB.VentaTipo === "CR" && Number(vB.Total) === 20000 && Number(vB.ClienteId) === Number(b.ClienteId));
    await shot("B3-fin.png");

    // ================= C) Anotan mientras se cobra =================
    await p.getByLabel("Buscar o abrir cuenta").fill("E2E Oscar");
    await p.getByLabel("Buscar o abrir cuenta").press("Enter");
    const m3 = p.getByRole("dialog");
    await m3.getByLabel("Buscar producto").fill("grip");
    await pausa(300);
    await m3.getByLabel("Buscar producto").press("Enter");
    await m3.getByText("Anotado: 1 × GRIP X UNID").waitFor();
    await m3.getByRole("button", { name: "Listo" }).click();
    await tarjeta("E2E Oscar").getByRole("button", { name: "Cobrar", exact: true }).click();
    await p.waitForURL(/\/ventas$/);
    await p.getByText(/Cobrando la cuenta de/).waitFor();
    await pausa(800);
    chequear("S9: la línea de la cuenta no muestra la casilla Caja", (await p.locator('label', { hasText: /^Caja$/ }).count()) === 0);
    // Otro cajero anota una cerveza mientras tanto.
    const oscar = await cuentaEnBase("E2E Oscar");
    await Cuenta.agregarItem(oscar.CuentaAbiertaId, { productoId: 7, cantidad: 1, precio: 8000, usuarioId: "Seba" });
    await p.getByRole("button", { name: "Pagar", exact: true }).click();
    const ef = p.locator("#efectivo-input");
    await ef.click();
    await pausa(200);
    await ef.pressSequentially("20000", { delay: 60 });
    await pausa(300);
    await p.getByRole("button", { name: "Facturar" }).click();
    await p.getByText(/La cuenta cambió desde que la cargaste/).waitFor();
    chequear("S7: el cobro se rechaza con el aviso", true);
    await shot("C1-cambio.png");
    chequear("S7: sin venta y la cuenta sigue abierta", (await cuentaEnBase("E2E Oscar")).CuentaAbiertaEstado === "A" &&
      Number((await q("SELECT COUNT(*) AS n FROM venta WHERE VentaId > ? AND VentaUsuario = ?", [maxVenta, USUARIO]))[0].n) === 2);
    // "Recargar la cuenta" trae lo nuevo al carrito sin salir de Ventas.
    await p.getByRole("button", { name: "Recargar la cuenta" }).click();
    await p.getByText("Cuenta recargada").waitFor();
    await pausa(800);
    chequear("S7: recargar deja el carrito con lo anotado por el otro (28.000)",
      /\/ventas$/.test(p.url()) && (await p.getByText("Gs. 28.000").count()) >= 1);
    await p.getByRole("button", { name: "Pagar", exact: true }).click();
    await p.locator("#efectivo-input").click();
    await pausa(200);
    await p.locator("#efectivo-input").pressSequentially("28000", { delay: 60 });
    await pausa(300);
    await p.getByRole("button", { name: "Facturar" }).click();
    await p.waitForURL(/\/cuentas-abiertas$/, { timeout: 10000 });
    const c3 = await cuentaEnBase("E2E Oscar");
    const v3 = (await q("SELECT Total FROM venta WHERE VentaId = ?", [c3.VentaId]))[0];
    chequear("S7: recargada se cobra completa (28.000)", c3.CuentaAbiertaEstado === "C" && Number(v3.Total) === 28000);
    // C2) se anuló mientras se cobraba: recargar avisa y vuelve a Cuentas abiertas.
    const idR = await Cuenta.crear({ nombre: "E2E Rita", localId: user.LocalId, usuarioId: USUARIO });
    await Cuenta.agregarItem(idR, { productoId: 7, cantidad: 1, precio: 8000, usuarioId: USUARIO });
    await p.goto(FRONT + "/cuentas-abiertas");
    await tarjeta("E2E Rita").getByRole("button", { name: "Cobrar", exact: true }).click();
    await p.waitForURL(/\/ventas$/);
    await p.getByText(/Cobrando la cuenta de/).waitFor();
    await pausa(800);
    await Cuenta.anular(idR, { motivo: "anulada en el e2e", usuarioId: "Seba" });
    await p.getByRole("button", { name: "Pagar", exact: true }).click();
    await p.locator("#efectivo-input").click();
    await pausa(200);
    await p.locator("#efectivo-input").pressSequentially("8000", { delay: 60 });
    await pausa(300);
    await p.getByRole("button", { name: "Facturar" }).click();
    await p.getByRole("button", { name: "Recargar la cuenta" }).click();
    await p.getByText("La cuenta de E2E Rita ya no está abierta").waitFor();
    await p.locator(".swal2-confirm").click();
    await p.waitForURL(/\/cuentas-abiertas$/, { timeout: 10000 });
    chequear("C2: anulada mientras se cobraba: avisa, vuelve a cuentas y no hay venta",
      (await cuentaEnBase("E2E Rita")).CuentaAbiertaEstado === "X" && !(await cuentaEnBase("E2E Rita")).VentaId);
    // ================= D) El carrito no coincide con lo anotado =================
    const idD = await Cuenta.crear({ nombre: "E2E Dani", localId: user.LocalId, usuarioId: USUARIO });
    await Cuenta.agregarItem(idD, { productoId: 78, cantidad: 1, precio: 20000, usuarioId: USUARIO });
    await Cuenta.agregarItem(idD, { productoId: 7, cantidad: 1, precio: 8000, usuarioId: USUARIO });
    await p.goto(FRONT + "/cuentas-abiertas");
    await tarjeta("E2E Dani").getByRole("button", { name: "Cobrar", exact: true }).click();
    await p.waitForURL(/\/ventas$/);
    await p.getByText(/Cobrando la cuenta de/).waitFor();
    await pausa(800);
    // Sin cambios: "Pagar" va directo al pago, sin aviso.
    await p.getByRole("button", { name: "Pagar", exact: true }).click();
    await pausa(500);
    chequear("D: sin cambios no hay aviso", (await p.getByText("El carrito no coincide con lo anotado").count()) === 0 && (await p.locator("#efectivo-input").count()) === 1);
    await p.keyboard.press("Escape");
    await pausa(500);
    if (await p.locator("#efectivo-input").count()) { await p.getByRole("button", { name: /Cancelar|Cerrar/ }).first().click().catch(() => {}); await pausa(400); }
    // Saca la cerveza del carrito.
    const filaCerveza = p.locator("tr", { hasText: /CERVEZA|PILSEN|BRAHMA/i }).first();
    const nombreCerveza = (await q("SELECT ProductoNombre FROM producto WHERE ProductoId = 7"))[0].ProductoNombre;
    await p.locator("tr", { hasText: nombreCerveza }).getByText("Eliminar", { exact: true }).click();
    await pausa(300);
    await p.getByRole("button", { name: "Pagar", exact: true }).click();
    await p.getByText("El carrito no coincide con lo anotado").waitFor();
    const aviso = await p.locator(".swal2-html-container").innerText();
    console.log("AVISO D:", aviso.replace(/\s+/g, " "));
    chequear("D: el aviso muestra el producto quitado y los totales", aviso.includes(nombreCerveza) && /1 · Gs\. 8\.000/.test(aviso) && /Total anotado: Gs\. 28\.000/.test(aviso) && /En el carrito: Gs\. 20\.000/.test(aviso));
    await shot("D1-aviso.png");
    await p.getByRole("button", { name: "Volver al carrito" }).click();
    await pausa(400);
    chequear("D: 'Volver al carrito' no abre el pago", (await p.locator("#efectivo-input").count()) === 0);
    await p.getByRole("button", { name: "Pagar", exact: true }).click();
    await p.getByRole("button", { name: "Cobrar igual" }).click();
    await p.locator("#efectivo-input").waitFor();
    await pausa(800);
    await p.locator("#efectivo-input").click();
    await pausa(200);
    await p.locator("#efectivo-input").pressSequentially("20000", { delay: 60 });
    await pausa(300);
    await p.getByRole("button", { name: "Facturar" }).click();
    await p.waitForURL(/\/cuentas-abiertas$/, { timeout: 10000 });
    const cD = await cuentaEnBase("E2E Dani");
    const vD = (await q("SELECT Total FROM venta WHERE VentaId = ?", [cD.VentaId]))[0];
    chequear("D: 'Cobrar igual' cierra la cuenta con lo del carrito (20.000)", cD.CuentaAbiertaEstado === "C" && Number(vD.Total) === 20000);
    void filaCerveza;

    // ================= E) Caja única, más usados y cantidad rápida =================
    await p.goto(FRONT + "/cuentas-abiertas");
    await p.getByRole("heading", { name: "Cuentas abiertas", exact: true }).waitFor();
    const caja = p.getByLabel("Buscar o abrir cuenta");
    chequear("E: la caja tiene el foco al entrar", await caja.evaluate((el) => el === document.activeElement));
    await caja.fill("E2E Eva");
    await caja.press("Enter");
    const mE = p.getByRole("dialog");
    await mE.getByText("Anotar en la cuenta de E2E Eva").waitFor();
    chequear("E: Enter con un nombre nuevo abre la cuenta y Anotar", true);
    await mE.getByText("Más usados").waitFor();
    const munich = (await q("SELECT ProductoNombre FROM producto WHERE ProductoId = 7"))[0].ProductoNombre;
    const botonMunich = mE.getByRole("button", { name: new RegExp("^" + munich.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")) });
    chequear("E: MUNICH y CANCHA están entre los más usados", (await botonMunich.count()) === 1 && (await mE.getByRole("button", { name: /^CANCHA/ }).count()) === 1);
    await botonMunich.click();
    await mE.getByText(`Anotado: 1 × ${munich}`).waitFor();
    chequear("E: un toque anota 1 al precio del producto", true);
    const bE = mE.getByLabel("Buscar producto");
    await bE.fill("3");
    await mE.getByText(/Cantidad: 3 · tocá un producto/).waitFor();
    await shot("E0-masusados.png");
    await botonMunich.click();
    await mE.getByText(`Anotado: 3 × ${munich}`).waitFor();
    chequear("E: un número y un toque anota esa cantidad", true);
    await bE.fill("2 grip");
    await mE.getByText(/^Cantidad: 2 · tocá el producto o Enter/).waitFor();
    await bE.press("Enter");
    await mE.getByText("Anotado: 2 × GRIP X UNID").waitFor();
    chequear("E: '2 grip' + Enter anota 2 de una vez", true);
    await mE.getByRole("button", { name: /^CANCHA/ }).click();
    const precioE = mE.getByLabel("Precio por unidad (Gs.)");
    const focoPrecio = await p.waitForFunction(
      () => document.activeElement?.getAttribute("placeholder") === "Monto", null, { timeout: 2000 }
    ).then(() => true, () => false);
    chequear("E: CANCHA pide el monto", (await precioE.inputValue()) === "" && focoPrecio);
    await precioE.fill("50000");
    await precioE.press("Enter");
    await mE.getByText("Anotado: 1 × CANCHA").waitFor();
    const eva = await cuentaEnBase("E2E Eva");
    const lineasE = await q("SELECT ProductoId AS id, CuentaAbiertaItemCantidad AS c, CuentaAbiertaItemPrecio AS pr FROM cuentaabiertaitem WHERE CuentaAbiertaId = ? ORDER BY CuentaAbiertaItemId", [eva.CuentaAbiertaId]);
    const precioMunich = Number((await q("SELECT COALESCE(NULLIF(ProductoPrecioUnitario,0), ProductoPrecioVenta) AS p FROM producto WHERE ProductoId = 7"))[0].p);
    console.log("DEBUG lineas E:", JSON.stringify(lineasE));
    chequear("E: base: munich 1 y 3, grip 2, cancha 50.000",
      JSON.stringify(lineasE.map((l) => [Number(l.id), Number(l.c), Number(l.pr)])) ===
      JSON.stringify([[7, 1, precioMunich], [7, 3, precioMunich], [78, 2, Number(lineasE[2]?.pr)], [1, 1, 50000]]));
    await mE.getByRole("button", { name: "Listo" }).click();
    await pausa(300);
    chequear("E: al cerrar, la caja queda vacía y con el foco", (await caja.inputValue()) === "" && (await caja.evaluate((el) => el === document.activeElement)));
    await caja.fill("e2e ev");
    await p.getByText("Enter: anotar en la cuenta de E2E Eva").waitFor();
    await caja.press("Enter");
    await mE.getByText("Anotar en la cuenta de E2E Eva").waitFor();
    chequear("E: Enter con parte del nombre abre Anotar en esa cuenta", true);
    await mE.getByRole("button", { name: "Listo" }).click();
    await caja.fill("E2E Eva");
    await p.getByRole("button", { name: "Abrir cuenta “E2E Eva”" }).click();
    await p.getByText("Ya hay una cuenta \"E2E Eva\"").waitFor();
    await shot("E1-repetida.png");
    await p.getByRole("button", { name: "Volver" }).click();
    await pausa(300);
    chequear("E: nombre repetido avisa y Volver no abre otra",
      Number((await q("SELECT COUNT(*) AS n FROM cuentaabierta WHERE CuentaAbiertaNombre = 'E2E Eva'"))[0].n) === 1);

    // ================= F) Deshacer, líneas agrupadas y cobrar desde Anotar =================
    await caja.fill("E2E Fede");
    await caja.press("Enter");
    const mF = p.getByRole("dialog");
    await mF.getByText("Anotar en la cuenta de E2E Fede").waitFor();
    await botonMunich.waitFor();
    await botonMunich.click();
    await mF.getByText(`Anotado: 1 × ${munich}`).waitFor();
    await botonMunich.click();
    await mF.getByRole("button", { name: "Deshacer" }).waitFor();
    await mF.getByRole("button", { name: "Deshacer" }).click();
    await mF.getByText(`Quitado: 1 × ${munich}`).waitFor();
    const fede = await cuentaEnBase("E2E Fede");
    const lf = await q("SELECT CuentaAbiertaItemAnulado AS a, CuentaAbiertaItemAnuladoUsuario AS u FROM cuentaabiertaitem WHERE CuentaAbiertaId = ? ORDER BY CuentaAbiertaItemId", [fede.CuentaAbiertaId]);
    chequear("F: Deshacer quita sólo lo último, con quién lo quitó", lf.length === 2 && lf[0].a === "N" && lf[1].a === "S" && lf[1].u === USUARIO);
    chequear("F: después de deshacer ya no ofrece Deshacer", (await mF.getByRole("button", { name: "Deshacer" }).count()) === 0);
    await mF.getByLabel("Buscar producto").fill("3");
    await botonMunich.click();
    await mF.getByText(`Anotado: 3 × ${munich}`).waitFor();
    await mF.getByRole("button", { name: "Listo" }).click();
    await pausa(300);
    const tF = tarjeta("E2E Fede");
    // COMBO MUNICH: 2 por 15.000, así que 4 sueltas son 2 combos.
    chequear("F: la tarjeta junta 1 + 3 en '4 × MUNICH' a precio de combo (30.000)",
      (await tF.getByText(`4 × ${munich}`).count()) === 1 && (await tF.getByText("(combo)").count()) === 1 &&
      (await tF.getByText("30.000", { exact: true }).count()) >= 1);
    chequear("F: la ✕ dice que quita la última anotación", (await tF.getByRole("button", { name: `Quitar la última anotación: 3 × ${munich}` }).count()) === 1);
    await shot("F1-agrupada.png");
    await caja.fill("E2E Fede");
    await caja.press("Enter");
    await mF.getByText("Anotar en la cuenta de E2E Fede").waitFor();
    await mF.getByRole("button", { name: "Cobrar", exact: true }).click();
    await p.waitForURL(/\/ventas$/);
    await p.getByText(/Cobrando la cuenta de/).waitFor();
    await pausa(800);
    const filasMunich = p.locator("tr", { hasText: munich });
    chequear("F: el carrito trae una sola línea de MUNICH con cantidad 4",
      (await filasMunich.count()) === 1 && (await filasMunich.locator("input").first().inputValue()) === "4");
    await p.getByRole("button", { name: "Pagar", exact: true }).click();
    await p.locator("#efectivo-input").waitFor();
    chequear("F: sin diferencias no hay aviso", (await p.getByText("El carrito no coincide con lo anotado").count()) === 0);
    await pausa(500);
    await p.locator("#efectivo-input").click();
    await pausa(200);
    await p.locator("#efectivo-input").pressSequentially("30000", { delay: 60 });
    await pausa(300);
    await p.getByRole("button", { name: "Facturar" }).click();
    await p.waitForURL(/\/cuentas-abiertas$/, { timeout: 10000 });
    const cF = await cuentaEnBase("E2E Fede");
    const vF = (await q("SELECT Total FROM venta WHERE VentaId = ?", [cF.VentaId]))[0];
    chequear("F: cobrar desde Anotar cierra la cuenta por 30.000 (dos combos)", cF.CuentaAbiertaEstado === "C" && Number(vF.Total) === 30000);
    const lF = await q("SELECT VentaProductoCantidad c, VentaProductoPrecioTotal t FROM ventaproducto WHERE VentaId = ?", [cF.VentaId]);
    chequear("F: la venta tiene 4 Munich por 30.000", lF.length === 1 && Number(lF[0].c) === 4 && Number(lF[0].t) === 30000);

    // ================= G) Historial de cerradas =================
    await p.getByRole("tab", { name: "Cerradas" }).click();
    const cerrada = (nombre) => p.locator("div.rounded-lg.border", { hasText: nombre }).filter({ has: p.getByRole("button", { name: "Ver detalle" }) });
    await cerrada("E2E Fede").first().waitFor();
    const tG = cerrada("E2E Fede").first();
    chequear("G: Fede aparece cobrada con su venta y quién cerró",
      (await tG.getByText("Cobrada", { exact: true }).count()) === 1 &&
      (await tG.getByText(`Venta N° ${cF.VentaId}`).count()) === 1 &&
      (await tG.getByText(`por ${USUARIO}`).count()) >= 1);
    chequear("G: Gary aparece como 'A su cuenta'", (await cerrada("E2E Gary").first().getByText("A su cuenta", { exact: true }).count()) === 1);
    chequear("G: hay resumen del día", (await p.getByText(/Cobradas: \d+ · Gs\./).count()) === 1);
    chequear("G: la tarjeta dice cómo se cobró (Fede: efectivo 30.000)", (await tG.getByText(/^Efectivo 30\.000$/).count()) >= 1);
    chequear("G: lo pasado a su cuenta también (Gary: 20.000)",
      (await cerrada("E2E Gary").first().getByText(/^A su cuenta 20\.000$/).count()) >= 1);
    chequear("G: con vuelto, el efectivo es lo cobrado (Nino pagó 50.000 una de 45.000)",
      (await cerrada("E2E Nino").first().getByText(/^Efectivo 45\.000$/).count()) >= 1);
    const tDani = cerrada("E2E Dani").first();
    chequear("G: cobrada distinto de lo anotado: muestra lo cobrado y aclara lo anotado (Dani 20.000 / 28.000)",
      (await tDani.locator(".text-xl").innerText()).trim() === "20.000" &&
      (await tDani.getByText(/^Anotado 28\.000$/).count()) >= 1);
    const resumen = await p.getByText(/Cobradas: \d+ · Gs\./).innerText();
    const formas = [...resumen.matchAll(/(Efectivo|Transferencia|POS|Voucher) Gs\. ([\d.]+)/g)]
      .reduce((a, m) => a + Number(m[2].replace(/\./g, "")), 0);
    const cobradasTotal = Number(resumen.match(/Cobradas: \d+ · Gs\. ([\d.]+)/)[1].replace(/\./g, ""));
    chequear("G: 'Cobradas Gs.' coincide con lo que entró por forma de pago", cobradasTotal === formas);
    chequear("G: el resumen suma por forma de pago", (await p.getByText(/Por forma de pago: .*Efectivo Gs\. [\d.]+/).count()) === 1);
    chequear("G: la pestaña dice Cuentas abiertas", (await p.title()) === "Cuentas abiertas");
    await shot("G-cerradas.png");
    await p.getByLabel("Buscar cuenta cerrada").fill("E2E Fe");
    chequear("G: el buscador filtra", (await cerrada("E2E Gary").count()) === 0 && (await cerrada("E2E Fede").count()) === 1);
    await tG.getByRole("button", { name: "Ver detalle" }).click();
    const mG = p.getByRole("dialog");
    await mG.waitFor();
    chequear("G: el detalle dice cómo se cobró", (await mG.getByText(/^Cobro: Efectivo 30\.000$/).count()) >= 1);
    chequear("G: el detalle muestra quién cerró y lo quitado", (await mG.getByText(new RegExp(`cerrada .* por ${USUARIO}`)).count()) === 1 &&
      (await mG.getByText(`Quitó ${USUARIO}`).count()) >= 1);
    await shot("G-historial.png");
    await mG.getByRole("button", { name: "Cerrar" }).click();
    const ayer = new Date(Date.now() - 86400000);
    const pad = (n) => String(n).padStart(2, "0");
    const diaAyer = `${ayer.getFullYear()}-${pad(ayer.getMonth() + 1)}-${pad(ayer.getDate())}`;
    // El turno abrió ayer 18:16 y Nino se cobró ayer 23:49: se ve junto con lo de hoy.
    const selTurno = p.getByLabel("Turno de caja");
    chequear("G: arranca por turno, en el turno abierto del cajero",
      /sin cerrar · vendedor/.test(await selTurno.locator("option:checked").innerText()));
    const apertura = (await q(
      "SELECT MAX(RegistroDiarioCajaId) AS m FROM registrodiariocaja WHERE UsuarioId = ? AND TipoGastoId = 2 AND TipoGastoGrupoId = 2", [USUARIO]))[0].m;
    await q("UPDATE registrodiariocaja SET RegistroDiarioCajaFecha = ? WHERE RegistroDiarioCajaId = ?", [`${diaAyer} 18:16:00`, apertura]);
    await q("UPDATE cuentaabierta SET CuentaAbiertaCierre = ? WHERE CuentaAbiertaNombre = 'E2E Nino' AND CuentaAbiertaEstado = 'C'", [`${diaAyer} 23:49:00`]);
    await p.getByLabel("Buscar cuenta cerrada").fill("");
    await p.getByLabel("Actualizar cerradas").click();
    await p.locator("option:checked", { hasText: "18:16, sin cerrar" }).waitFor({ state: "attached" });
    await cerrada("E2E Fede").first().waitFor();
    chequear("G: el turno que cruza la medianoche muestra lo de ayer y lo de hoy juntos",
      (await cerrada("E2E Nino").count()) >= 1 && (await cerrada("E2E Fede").count()) === 1);
    chequear("G: el total del turno no cambia al cruzar la medianoche",
      (await p.getByText(/Cobradas: \d+ · Gs\./).innerText()) === resumen);
    // Una venta que no pasó por una cuenta se informa aparte y entra en el total del turno.
    const cobradoTurno = Number(resumen.match(/Cobradas: \d+ · Gs\. ([\d.]+)/)[1].replace(/\./g, "")) +
      Number(resumen.match(/A su cuenta: \d+ · Gs\. ([\d.]+)/)[1].replace(/\./g, ""));
    chequear("G: sin ventas directas no se habla de ellas", (await p.getByText(/Ventas directas/).count()) === 0);
    await q("UPDATE cuentaabierta SET VentaId = NULL WHERE CuentaAbiertaNombre = 'E2E Fede'");
    await p.getByLabel("Actualizar cerradas").click();
    await p.getByText(/Ventas directas, sin cuenta: 1 · Gs\. 30\.000/).waitFor({ timeout: 10000 }).catch(() => {});
    chequear("G: la venta directa se informa aparte", (await p.getByText(/Ventas directas, sin cuenta: 1 · Gs\. 30\.000/).count()) === 1);
    await q("UPDATE cuentaabierta SET VentaId = ? WHERE CuentaAbiertaNombre = 'E2E Fede'", [cF.VentaId]);
    const totTurno = await p.getByText(/Total de ventas del turno: Gs\./).innerText();
    chequear("G: el total del turno suma cuentas y directas por forma de pago",
      /Efectivo Gs\. [\d.]+/.test(totTurno) && Number(totTurno.match(/turno: Gs\. ([\d.]+)/)[1].replace(/\./g, "")) >= cobradoTurno);
    await p.getByLabel("Actualizar cerradas").click();
    await p.getByText(/Ventas directas/).waitFor({ state: "detached" });
    await shot("G-turno.png");
    await p.getByRole("button", { name: "Por día" }).click();
    await p.getByLabel("Día de cierre").fill(diaAyer);
    await cerrada("E2E Nino").first().waitFor();
    await p.getByText(/No se cerró ninguna cuenta ese día|Ninguna cuenta coincide|Cerrada/).first().waitFor();
    await pausa(500);
    chequear("G: por día, ayer no muestra las de hoy", (await cerrada("E2E Fede").count()) === 0);
    await p.getByRole("tab", { name: "Cerradas" }).focus();
    await p.keyboard.press("ArrowLeft");
    chequear("G: la flecha izquierda pasa a Abiertas con el foco",
      (await p.getByRole("tab", { name: "Abiertas" }).getAttribute("aria-selected")) === "true" &&
      (await p.getByRole("tab", { name: "Abiertas" }).evaluate((el) => el === document.activeElement)));
    await p.keyboard.press("ArrowRight");
    chequear("G: la flecha derecha vuelve a Cerradas", (await p.getByRole("tab", { name: "Cerradas" }).getAttribute("aria-selected")) === "true");
    await p.getByRole("tab", { name: "Abiertas" }).click();
    await pausa(300);
    chequear("G: volver a Abiertas con el mouse muestra la caja con el foco",
      await p.getByLabel("Buscar o abrir cuenta").evaluate((el) => el === document.activeElement));

    // ================= H) Administrador sin local (local "TODOS") =================
    const adm = (await q("SELECT * FROM usuario WHERE UsuarioIsAdmin = 'S' AND COALESCE(LocalId, 0) = 0 AND UsuarioEstado = 'A' ORDER BY UsuarioId LIMIT 1"))[0];
    if (!adm) chequear("H: hay un administrador sin local en la base", false);
    else {
      const hSalon = await Cuenta.crear({ nombre: "E2E Hugo", localId: 1, usuarioId: adm.UsuarioId });
      await Cuenta.agregarItem(hSalon, { productoId: 7, cantidad: 1, precio: 8000, usuarioId: adm.UsuarioId });
      await Cuenta.crear({ nombre: "E2E Gimena", localId: 2, usuarioId: adm.UsuarioId });
      const userA = { id: adm.UsuarioId, email: adm.UsuarioCorreo, nombre: adm.UsuarioNombre, isAdmin: "S", estado: adm.UsuarioEstado, LocalId: adm.LocalId };
      const tokenA = jwt.sign({ id: userA.id, email: userA.email, isAdmin: "S", estado: userA.estado, LocalId: userA.LocalId }, process.env.JWT_SECRET, { expiresIn: "1h" });
      const ctxA = await browser.newContext({ viewport: { width: 1366, height: 900 } });
      await ctxA.addInitScript(([t, us]) => { localStorage.setItem("token", t); localStorage.setItem("user", us); localStorage.setItem("permisos", "{}"); }, [tokenA, JSON.stringify(userA)]);
      const pa = await ctxA.newPage();
      pa.on("pageerror", (e) => errores.push(e.message));
      await pa.goto(FRONT + "/cuentas-abiertas");
      await pa.getByRole("heading", { name: "Cuentas abiertas", exact: true }).waitFor();
      const selLocal = pa.getByLabel("Local de las cuentas");
      await selLocal.waitFor({ timeout: 10000 }).catch(() => {});
      chequear("H: el admin sin local ve el selector de local", await selLocal.isVisible());
      if (await selLocal.isVisible()) {
        await selLocal.selectOption("1");
        await pa.getByRole("button", { name: "E2E Hugo", exact: true }).waitFor();
        chequear("H: en SALON ve las del salón y no las del gimnasio",
          (await pa.getByRole("button", { name: "E2E Gimena", exact: true }).count()) === 0);
        await selLocal.selectOption("2");
        await pa.getByRole("button", { name: "E2E Gimena", exact: true }).waitFor();
        chequear("H: en GIMNASIO ve las del gimnasio", (await pa.getByRole("button", { name: "E2E Hugo", exact: true }).count()) === 0);
        await pa.getByLabel("Buscar o abrir cuenta").fill("E2E Hilda");
        await pa.keyboard.press("Enter");
        await pa.getByRole("dialog").getByText("Anotar en la cuenta de E2E Hilda").waitFor();
        await pa.getByRole("dialog").getByText("Más usados").waitFor({ timeout: 10000 }).catch(() => {});
        chequear("H: Anotar muestra los más usados del local elegido", (await pa.getByRole("dialog").getByText("Más usados").count()) === 1);
        chequear("H: la cuenta se abre en el local elegido", Number((await cuentaEnBase("E2E Hilda"))?.LocalId) === 2);
        await pa.getByRole("dialog").getByRole("button", { name: "Listo" }).click();
        await pa.getByRole("tab", { name: "Cerradas" }).click();
        await pa.getByText(/No se cerró ninguna cuenta|Cobradas:/).first().waitFor();
        chequear("H: Cerradas no da error para el admin", (await pa.getByText("Indicá el local").count()) === 0);
        await pa.reload();
        await pa.getByLabel("Local de las cuentas").waitFor();
        chequear("H: recuerda el local elegido", (await pa.getByLabel("Local de las cuentas").inputValue()) === "2");
      }
      chequear("H: sin error 'Indicá el local'", (await pa.getByText("Indicá el local").count()) === 0);
      await ctxA.close();
    }
    // ================= I) Cuentas de días anteriores =================
    const iOlga = await Cuenta.crear({ nombre: "E2E Olga", localId: user.LocalId, usuarioId: USUARIO });
    await Cuenta.agregarItem(iOlga, { productoId: 7, cantidad: 1, precio: 15000, usuarioId: USUARIO });
    const iUli = await Cuenta.crear({ nombre: "E2E Ulises", localId: user.LocalId, usuarioId: USUARIO });
    await Cuenta.agregarItem(iUli, { productoId: 7, cantidad: 1, precio: 8000, usuarioId: USUARIO });
    await Cuenta.crear({ nombre: "E2E Hoy", localId: user.LocalId, usuarioId: USUARIO });
    await q("UPDATE cuentaabierta SET CuentaAbiertaFecha = CuentaAbiertaFecha - INTERVAL '3 days' WHERE CuentaAbiertaId = ?", [iOlga]);
    await q("UPDATE cuentaabierta SET CuentaAbiertaFecha = CuentaAbiertaFecha - INTERVAL '1 day' WHERE CuentaAbiertaId = ?", [iUli]);
    await p.goto(FRONT + "/cuentas-abiertas");
    await p.getByRole("button", { name: "E2E Hoy", exact: true }).waitFor();
    const nombres = await p.locator("div.rounded-lg.border button.group").allTextContents();
    chequear("I: las de días anteriores van primero, la más vieja arriba",
      nombres[0]?.trim() === "E2E Olga" && nombres[1]?.trim() === "E2E Ulises");
    chequear("I: etiqueta 'Abierta hace 3 días'", (await tarjeta("E2E Olga").getByText("Abierta hace 3 días").count()) === 1);
    chequear("I: etiqueta 'Abierta ayer'", (await tarjeta("E2E Ulises").getByText("Abierta ayer").count()) === 1);
    chequear("I: la de hoy no tiene etiqueta", (await tarjeta("E2E Hoy").getByText(/Abierta (ayer|hace)/).count()) === 0);
    const avisoViejas = p.getByText(/cuentas de días anteriores sin cobrar/);
    chequear("I: aviso arriba con cantidad y total",
      (await avisoViejas.count()) === 1 && /2 cuentas de días anteriores sin cobrar · Gs\.\s*23\.000/.test(await avisoViejas.textContent()));
    await shot("I-dias-anteriores.png");
    await p.getByRole("tab", { name: "Cerradas" }).click();
    chequear("I: el aviso no se muestra en Cerradas", (await p.getByText(/días anteriores sin cobrar/).count()) === 0);

    chequear("sin excepciones en la página", errores.length === 0);
    if (errores.length) console.log(errores);
  } catch (e) {
    console.error("ERROR PASO:", e.message);
    await shot("error.png").catch(() => {});
    ok.push(["script completo", false]);
  } finally {
    if (browser) await browser.close().catch(() => {});
    // ---- restaurar ----
    // Cada paso por separado: si uno falla se avisa y se siguen los demás.
    // Las cuentas van primero porque apuntan a sus ventas.
    const paso = async (sql, params) => {
      try { await q(sql, params); } catch (e) { console.error("NO SE RESTAURÓ:", sql.slice(0, 60), "-", e.message); ok.push(["restaurar la base", false]); }
    };
    const ventas = `SELECT VentaId FROM venta WHERE VentaId > ${maxVenta} AND VentaUsuario = '${USUARIO}'`;
    await paso("DELETE FROM cuentaabiertaitem WHERE CuentaAbiertaId IN (SELECT CuentaAbiertaId FROM cuentaabierta WHERE CuentaAbiertaNombre LIKE 'E2E %')");
    await paso("DELETE FROM cuentaabierta WHERE CuentaAbiertaNombre LIKE 'E2E %'");
    await paso(`DELETE FROM ventacreditopago WHERE VentaCreditoId IN (SELECT VentaCreditoId FROM ventacredito WHERE VentaId IN (${ventas}))`);
    await paso(`DELETE FROM ventacredito WHERE VentaId IN (${ventas})`);
    await paso(`DELETE FROM ventaproducto WHERE VentaId IN (${ventas})`);
    await paso(`DELETE FROM venta WHERE VentaId IN (${ventas})`);
    await paso("DELETE FROM registrodiariocaja WHERE RegistroDiarioCajaId > ? AND CajaId = ?", [maxReg, CAJA]);
    await paso("UPDATE caja SET CajaMonto = ? WHERE CajaId = ?", [cajaAntes, CAJA]);
    for (const r of prods) await paso("UPDATE producto SET ProductoStock = ?, ProductoStockUnitario = ? WHERE ProductoId = ?", [r.ProductoStock, r.ProductoStockUnitario, r.ProductoId]);
    for (const r of almacen) await paso("UPDATE productoalmacen SET ProductoAlmacenStock = ?, ProductoAlmacenStockUnitario = ? WHERE ProductoId = ? AND AlmacenId = ?", [r.ProductoAlmacenStock, r.ProductoAlmacenStockUnitario, r.ProductoId, r.AlmacenId]);
    await db.end();
  }
  process.exit(ok.every(([, c]) => c) ? 0 : 1);
})().catch((e) => { console.error("ERROR SCRIPT:", e.message); process.exit(1); });
