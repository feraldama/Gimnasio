// Validaciones de cuentas abiertas (migración 032). Sin base, para poder
// testearlas solas.

const NOMBRE_MAX = 60;
const CANTIDAD_MAX = 999;
// Tope de precio por unidad: evita un monto absurdo por un dedo de más.
const PRECIO_MAX = 100000000;
const MOTIVO_MIN = 3;
const MOTIVO_MAX = 200;

const vacio = (v) => v === undefined || v === null || String(v).trim() === "";

function entero(v) {
  if (vacio(v)) return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
}

function validarNombre(nombre) {
  const n = String(nombre ?? "").trim();
  if (!n) return { error: "Escribí el nombre o apodo de la cuenta" };
  if (n.length > NOMBRE_MAX) {
    return { error: `El nombre no puede superar ${NOMBRE_MAX} caracteres` };
  }
  return { nombre: n };
}

/**
 * Una anotación: ProductoId, Cantidad y Precio (por unidad). Sin Precio se usa
 * el del producto (precio: null); un 0 explícito vale, porque CANCHA tiene
 * precio 0 y se cobra a mano.
 */
function validarItem(body) {
  const b = body || {};
  const productoId = entero(b.ProductoId);
  if (!(productoId > 0)) return { error: "Elegí un producto" };
  const cantidad = entero(b.Cantidad);
  if (!(cantidad >= 1 && cantidad <= CANTIDAD_MAX)) {
    return { error: `La cantidad tiene que ser un número entero entre 1 y ${CANTIDAD_MAX}` };
  }
  const precio = entero(b.Precio);
  if (precio !== null && !(precio >= 0 && precio <= PRECIO_MAX)) {
    return { error: "El precio tiene que ser un número entero, sin decimales, de 0 en adelante" };
  }
  return { productoId, cantidad, precio };
}

function validarMotivoAnulacion(motivo) {
  const m = String(motivo ?? "").trim();
  if (m.length < MOTIVO_MIN) {
    return { error: `Indicá el motivo de la anulación (mínimo ${MOTIVO_MIN} caracteres)` };
  }
  if (m.length > MOTIVO_MAX) {
    return { error: `El motivo no puede superar ${MOTIVO_MAX} caracteres` };
  }
  return { motivo: m };
}

/** Día del historial de cerradas: "AAAA-MM-DD" y que exista en el calendario. */
function validarDia(valor) {
  const v = String(valor ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (m) {
    const [a, mes, d] = m.slice(1).map(Number);
    const f = new Date(Date.UTC(a, mes - 1, d));
    if (f.getUTCFullYear() === a && f.getUTCMonth() === mes - 1 && f.getUTCDate() === d) return { dia: v };
  }
  return { error: "Fecha inválida (AAAA-MM-DD)" };
}

/**
 * Total de un producto anotado `cantidad` veces a `precio`, con su combo si lo
 * tiene: combos completos al precio del combo y el resto al precio anotado,
 * como el POS. Nunca más que lo anotado (un precio puesto a mano por debajo
 * del combo se respeta). Misma regla en client/src/utils/cuentasAbiertasLineas.ts.
 */
function totalConCombo(cantidad, precio, combo) {
  const anotado = cantidad * precio;
  const cc = combo ? Number(combo.ComboCantidad) : 0;
  if (!(cc > 0) || cantidad < cc) return anotado;
  const conCombo = Math.floor(cantidad / cc) * Number(combo.ComboPrecio) + (cantidad % cc) * precio;
  return Math.min(anotado, conCombo);
}

/**
 * Total de una cuenta: las líneas vigentes del mismo producto y precio se
 * juntan (1 + 1 Munich anotadas por separado = 2) y se les aplica el combo.
 */
function totalCuentaConCombos(items, combos = []) {
  const comboDe = new Map(combos.map((k) => [Number(k.ProductoId), k]));
  const grupos = new Map();
  for (const i of items) {
    if (i.CuentaAbiertaItemAnulado !== "N") continue;
    const precio = Number(i.CuentaAbiertaItemPrecio);
    const clave = `${Number(i.ProductoId)}|${precio}`;
    const g = grupos.get(clave) || { productoId: Number(i.ProductoId), precio, cantidad: 0 };
    g.cantidad += Number(i.CuentaAbiertaItemCantidad);
    grupos.set(clave, g);
  }
  let total = 0;
  for (const g of grupos.values()) total += totalConCombo(g.cantidad, g.precio, comboDe.get(g.productoId));
  return total;
}

// Grupo del ingreso de caja de una venta → forma de pago (ventaTx.js). El
// efectivo va en el grupo 1 si la venta es de contado y en el 3 si es a crédito.
const FORMA_DE_GRUPO = { 1: "efectivo", 3: "efectivo", 4: "pos", 5: "voucher", 6: "transferencia" };

/**
 * Cómo se cobró una venta: monto por forma de pago, desde sus ingresos de
 * caja (sin los cobros de crédito posteriores). Lo que no entró a caja se
 * pasó a la cuenta del cliente.
 * @param {{grupo: number, monto: number|string}[]} movimientos
 * @param {number|string} totalVenta
 */
function resumirPagos(movimientos, totalVenta) {
  const pagos = { efectivo: 0, pos: 0, voucher: 0, transferencia: 0, credito: 0 };
  for (const m of movimientos) {
    const forma = FORMA_DE_GRUPO[Number(m.grupo)];
    if (forma) pagos[forma] += Number(m.monto) || 0;
  }
  const entro = pagos.efectivo + pagos.pos + pagos.voucher + pagos.transferencia;
  pagos.credito = Math.max(0, (Number(totalVenta) || 0) - entro);
  return pagos;
}

module.exports = {
  resumirPagos,
  totalConCombo,
  totalCuentaConCombos,
  validarNombre,
  validarItem,
  validarMotivoAnulacion,
  validarDia,
  NOMBRE_MAX,
};
