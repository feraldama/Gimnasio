// Pago o ingreso que el cajero carga desde el POS ("Pagos" en Ventas) sobre
// su caja abierta: un salario, un gasto chico, un ingreso extra.
//
// Antes el POS hacía cuatro llamadas sueltas (crear el registro, leer el
// estado, leer la caja, PUT del monto) y la última siempre fallaba: el
// registro quedaba grabado y la pantalla decía "No se pudo registrar el pago".
// Ahora es una sola llamada (POST /registrodiariocaja/pago) y una transacción
// (models/registrodiariocaja.model.js, registrarPagoTx).
const { TIPO_GASTO_CIERRE, TIPO_GASTO_APERTURA, TIPO_GASTO_GRUPO_CAJA } = require("./cajaApertura");
const { DETALLE_MAX } = require("./correccionCaja");

/**
 * @returns {{pago:{TipoGastoId:number,TipoGastoGrupoId:number,monto:number,detalle:string}} | {error:string}}
 */
function validarPagoCaja(body = {}) {
  const tipo = Number(body.TipoGastoId);
  if (tipo !== TIPO_GASTO_CIERRE && tipo !== TIPO_GASTO_APERTURA) {
    return { error: "Elegí si es un egreso o un ingreso (tipo)" };
  }
  const grupo = Number(body.TipoGastoGrupoId);
  // El grupo 2 es el de apertura/cierre: esos sólo los crea la pantalla de
  // apertura y cierre de caja.
  // 32767: la columna es smallint.
  if (!Number.isInteger(grupo) || grupo <= 0 || grupo > 32767 || grupo === TIPO_GASTO_GRUPO_CAJA) {
    return { error: "Elegí el grupo del tipo de gasto" };
  }
  const monto = Math.round(Number(body.RegistroDiarioCajaMonto));
  if (body.RegistroDiarioCajaMonto === null || body.RegistroDiarioCajaMonto === "" ||
      !Number.isFinite(monto) || monto <= 0) {
    return { error: "El monto tiene que ser mayor a cero" };
  }
  const detalle = String(body.RegistroDiarioCajaDetalle ?? "").trim();
  if (detalle.length > DETALLE_MAX) {
    return { error: `El detalle no puede superar ${DETALLE_MAX} caracteres` };
  }
  return { pago: { TipoGastoId: tipo, TipoGastoGrupoId: grupo, monto, detalle } };
}

module.exports = { validarPagoCaja };
