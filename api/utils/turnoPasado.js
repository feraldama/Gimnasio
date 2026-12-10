// Turno de un día en que no se abrió la caja: el supervisor lo crea en
// Corrección de caja (POST /correcciones/turno-pasado) con su apertura y su
// cierre ya hechos, y después carga ahí las ventas y egresos con "Cargar
// venta/egreso que faltó". Reemplaza a cambiar fechas a mano en la base.
//
// Acá sólo se valida el body; las reglas que miran la base (caja abierta,
// superposición) están en models/correccionCaja.model.js, crearTurnoPasadoTx.
const { dentroDePlazo } = require("./correccionCaja");

const RE_FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_HORA = /^(\d{2}):(\d{2})$/;

function montoEntero(v) {
  if (v === "" || v == null) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function hora(v) {
  const m = RE_HORA.exec(String(v ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h <= 23 && mi <= 59 ? { h, mi } : null;
}

/**
 * @param {object} body  { CajaId, fecha, horaApertura, horaCierre, montoApertura, montoCierre }
 * @param {{hoyISO:string, ahora:Date, plazoDias:number}} ctx
 * @returns {{turno:{cajaId:number, aperturaFecha:Date, cierreFecha:Date, montoApertura:number, montoCierre:number}} | {error:string}}
 */
function validarTurnoPasado(body = {}, { hoyISO, ahora, plazoDias }) {
  const cajaId = Number(body.CajaId);
  if (!Number.isInteger(cajaId) || cajaId <= 0) return { error: "Elegí la caja" };

  const f = RE_FECHA.exec(String(body.fecha ?? "").trim());
  const dia = f ? new Date(Number(f[1]), Number(f[2]) - 1, Number(f[3])) : null;
  if (!dia || dia.getMonth() !== Number(f[2]) - 1 || dia.getDate() !== Number(f[3])) {
    return { error: "La fecha no es válida (AAAA-MM-DD)" };
  }
  const ha = hora(body.horaApertura);
  const hc = hora(body.horaCierre);
  if (!ha || !hc) return { error: "Las horas de apertura y cierre tienen que ser HH:MM" };
  const aperturaFecha = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate(), ha.h, ha.mi);
  const cierreFecha = new Date(dia.getFullYear(), dia.getMonth(), dia.getDate(), hc.h, hc.mi);
  if (cierreFecha <= aperturaFecha) {
    return { error: "La hora de cierre tiene que ser posterior a la de apertura" };
  }
  if (cierreFecha > ahora) {
    return { error: "El cierre no puede quedar en el futuro: todavía no pasó esa hora" };
  }
  if (!dentroDePlazo(dia, hoyISO, plazoDias)) {
    return { error: `Sólo se pueden cargar días de los últimos ${plazoDias} días (plazo de corrección)` };
  }

  const montoApertura = montoEntero(body.montoApertura);
  const montoCierre = montoEntero(body.montoCierre);
  if (montoApertura == null || montoCierre == null) {
    return { error: "Los montos de apertura y de cierre tienen que ser enteros, cero o mayores" };
  }
  return { turno: { cajaId, aperturaFecha, cierreFecha, montoApertura, montoCierre } };
}

module.exports = { validarTurnoPasado };
