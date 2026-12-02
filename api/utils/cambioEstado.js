// Historial de cambios de estado hechos a mano en suscripciones y reservas de
// cancha (tabla cambioestado, migración 030).
//
// Qué se registra (debeRegistrar), por los caminos de edición, cancelación
// de serie y eliminación (models/cambioEstado.model.js):
//   - reservas: todo cambio de estado hecho a mano (marcar "Pagada" sin
//     cobro también es de control);
//   - suscripciones: sólo lo que entra o sale de Cancelada o Suspendida, y
//     las eliminaciones. Vigente/vencida/futura se recalculan por fechas en
//     cada edición y sólo ensuciarían el historial.
// Qué se muestra en "Control de caja por usuario" (clasificarCambio):
//   CANCELACION   pasar a cancelada: suscripción 'C', reserva 'X'
//   ELIMINACION   borrar el registro (despues = 'ELIMINADA')
//   REACTIVACION  salir de cancelada (una reserva cancelada que pasa a
//                 pagada sin cobro es justo lo que hay que poder ver)
// Suspender, vencer o cobrar no son de control y no aparecen.
//
// Cobrar y anular el cobro de una reserva no pasan por acá: dejan su rastro
// en la caja (registrodiariocaja).

const ELIMINADA = "ELIMINADA";
const CANCELADO = { SUSCRIPCION: "C", RESERVA: "X" };

const NOMBRE_ENTIDAD = { SUSCRIPCION: "suscripción", RESERVA: "reserva" };
const NOMBRE_ESTADO = {
  SUSCRIPCION: { A: "vigente", V: "vencida", F: "futura", S: "suspendida", C: "cancelada" },
  RESERVA: { R: "reservada", P: "pagada", X: "cancelada" },
};

const MANUALES_SUSCRIPCION = new Set(["C", "S"]);

/** ¿Este cambio va al historial? */
function debeRegistrar({ entidad, antes, despues }) {
  if (antes === despues) return false;
  if (despues === ELIMINADA || entidad !== "SUSCRIPCION") return true;
  return MANUALES_SUSCRIPCION.has(antes) || MANUALES_SUSCRIPCION.has(despues);
}

/** 'CANCELACION' | 'ELIMINACION' | 'REACTIVACION' | null. */
function clasificarCambio({ entidad, antes, despues }) {
  if (despues === ELIMINADA) return "ELIMINACION";
  const cancelado = CANCELADO[entidad];
  if (despues === cancelado && antes !== cancelado) return "CANCELACION";
  if (antes === cancelado && despues !== cancelado) return "REACTIVACION";
  return null;
}

/** "Cancelación suscripción #12", "Reactivación reserva #5 (a pagada)". */
function descripcionCambio(c) {
  const tipo = clasificarCambio(c);
  const que = `${NOMBRE_ENTIDAD[c.entidad] || c.entidad} #${c.entidadId}`;
  if (tipo === "CANCELACION") return `Cancelación ${que}`;
  if (tipo === "ELIMINACION") return `Eliminación ${que}`;
  if (tipo === "REACTIVACION") {
    const a = NOMBRE_ESTADO[c.entidad]?.[c.despues] || c.despues;
    return `Reactivación ${que} (a ${a})`;
  }
  return `Cambio de estado ${que}`;
}

const ddmmaaaa = (v) => {
  const t = String(v || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t.split("-").reverse().join("/") : "";
};
const hhmm = (v) => {
  const m = /(\d{2}):(\d{2})/.exec(String(v || "").slice(10));
  return m ? `${m[1]}:${m[2]}` : "";
};

/** Texto para leer qué era: cliente, plan o cancha, fechas. */
function detalleCambio(c) {
  const d = c.datos || {};
  if (c.entidad === "SUSCRIPCION") {
    const periodo = d.inicio && d.fin ? `${ddmmaaaa(d.inicio)} a ${ddmmaaaa(d.fin)}` : "";
    return [d.cliente, d.plan, periodo].filter(Boolean).join(" · ");
  }
  const horario = [ddmmaaaa(d.fecha), hhmm(d.horaInicio) && `${hhmm(d.horaInicio)} a ${hhmm(d.horaFin)}`]
    .filter(Boolean)
    .join(" ");
  return [d.cliente, d.cancha, horario].filter(Boolean).join(" · ");
}

/** Monto de lo cancelado: el de la reserva; una suscripción no tiene. */
function montoCambio(c) {
  const m = c.datos?.monto;
  return m == null || m === "" ? null : Number(m);
}

module.exports = {
  ELIMINADA,
  CANCELADO,
  debeRegistrar,
  clasificarCambio,
  descripcionCambio,
  detalleCambio,
  montoCambio,
};
