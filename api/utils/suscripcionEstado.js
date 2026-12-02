// Estados posibles de una suscripción (columna suscripcion.SuscripcionEstado char(1)).
// A = Activa  (hoy está dentro del rango de vigencia)
// V = Vencida (hoy es posterior a SuscripcionFechaFin)
// F = Futura  (hoy es anterior a SuscripcionFechaInicio)
// C = Cancelada (decisión manual del usuario; no se calcula por fechas)
// S = Suspendida (decisión manual; no se calcula por fechas)
const ESTADOS = {
  ACTIVA: "A",
  VENCIDA: "V",
  FUTURA: "F",
  CANCELADA: "C",
  SUSPENDIDA: "S",
};

const { todayLocalISO } = require("./dateUtils");

function calcularEstadoPorFechas(fechaInicio, fechaFin) {
  if (!fechaInicio || !fechaFin) return ESTADOS.CANCELADA;
  const hoy = todayLocalISO();
  const ini = String(fechaInicio).split("T")[0];
  const fin = String(fechaFin).split("T")[0];
  if (hoy < ini) return ESTADOS.FUTURA;
  if (hoy > fin) return ESTADOS.VENCIDA;
  return ESTADOS.ACTIVA;
}

const MANUALES = new Set([ESTADOS.CANCELADA, ESTADOS.SUSPENDIDA]);

/**
 * Estado que queda al editar una suscripción.
 *   enviado undefined  la edición no tocó el estado (formulario "Editar"):
 *                      una cancelada o suspendida SIGUE así; las demás se
 *                      recalculan por las fechas (pueden haber cambiado).
 *   enviado "" o null  "Reactivar": se recalcula por las fechas.
 *   enviado A/V/F/C/S  se respeta.
 * Antes "sin estado" y "vacío" eran lo mismo y editar una cancelada la
 * reactivaba sin aviso.
 */
function estadoAlEditar({ enviado, actual, inicio, fin }) {
  if (enviado === undefined) {
    return MANUALES.has(actual) ? actual : calcularEstadoPorFechas(inicio, fin);
  }
  return enviado || calcularEstadoPorFechas(inicio, fin);
}

module.exports = { ESTADOS, calcularEstadoPorFechas, estadoAlEditar };
