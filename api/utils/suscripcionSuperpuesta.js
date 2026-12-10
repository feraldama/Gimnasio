// Aviso de suscripción duplicada (caja-correcciones-winners S6). Se avisa y
// no se bloquea: renovar por adelantado es legítimo, así que el cliente
// reenvía con ConfirmarDuplicado: true si el cajero confirma.
const CODIGO = "SUSCRIPCION_SUPERPUESTA";

/** Cuerpo del 409 a partir de la suscripción existente. */
function respuestaSuperpuesta(existente) {
  return {
    code: CODIGO,
    message: `Este socio ya tiene ${existente.PlanNombre} del ${existente.inicio} al ${existente.fin}. ¿Cargar igual?`,
    existente,
  };
}

/** Sólo un true explícito confirma (no "true", no 1). */
function confirmado(body) {
  return body?.ConfirmarDuplicado === true;
}

module.exports = { CODIGO, respuestaSuperpuesta, confirmado };
