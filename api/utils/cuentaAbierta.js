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

module.exports = {
  validarNombre,
  validarItem,
  validarMotivoAnulacion,
  NOMBRE_MAX,
};
