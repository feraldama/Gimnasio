// Reporte de gerencia "Socios para recuperar": personas cuya ÚLTIMA cobertura
// terminó hace entre `diasDesde` y `diasHasta` días y no tienen otra
// suscripción vigente ni futura. Es la lista de a quién llamar para que
// vuelva; "Suscripciones próximas a vencer" mira hacia adelante, éste mira a
// los que ya se fueron.
//
// DEFINICIONES
//   ÚLTIMA COBERTURA  MAX(SuscripcionFechaFin) del cliente entre sus
//                     suscripciones no anuladas (estado <> 'C'). Tomar el
//                     máximo es lo que excluye a quien ya renovó: si tiene un
//                     plan vigente o futuro, su última cobertura no venció.
//   DÍAS SIN PLAN     hoy − última cobertura. SuscripcionFechaFin es el último
//                     día cubierto, así que vencido ayer = 1 día.
//   SUSCRIPCIONES     Cantidad histórica de suscripciones no anuladas del
//                     cliente: 1 = vino una sola vez; más = socio que ya
//                     renovaba y se cortó (suele ser más fácil de recuperar).
//   WHATSAPP          Número para wa.me si el teléfono es un celular
//                     (utils/whatsapp.js); null si no lo es.
//   CONTACTO          Último contacto por WhatsApp desde la lista, posterior
//                     al vencimiento, y cuántas veces (contactosocio,
//                     migración 031; regla en models/contactoSocio.model.js).
//   SEGUIMIENTO       De los contactados en los últimos 30 días, cuántos
//                     volvieron a pagar después del contacto.

const DIAS_DESDE_DEFAULT = 1;
const DIAS_HASTA_DEFAULT = 60;
const DIAS_MAX = 365;

function parseEnteroDias(valor, porDefecto) {
  if (valor == null || String(valor).trim() === "") return porDefecto;
  const t = String(valor).trim();
  if (!/^\d+$/.test(t)) return NaN;
  return Number(t);
}

/**
 * Valida `?diasDesde=&diasHasta=` (enteros 0..365, desde <= hasta).
 * Devuelve `{ diasDesde, diasHasta }` o `{ error }`.
 */
function parseRangoDias(query) {
  const q = query || {};
  const diasDesde = parseEnteroDias(q.diasDesde, DIAS_DESDE_DEFAULT);
  const diasHasta = parseEnteroDias(q.diasHasta, DIAS_HASTA_DEFAULT);
  if (
    !Number.isInteger(diasDesde) ||
    !Number.isInteger(diasHasta) ||
    diasDesde > DIAS_MAX ||
    diasHasta > DIAS_MAX
  ) {
    return {
      error: `Los días deben ser números enteros entre 0 y ${DIAS_MAX}`,
    };
  }
  if (diasDesde > diasHasta) {
    return { error: "El mínimo de días no puede ser mayor que el máximo" };
  }
  return { diasDesde, diasHasta };
}

/** Totales del pie del reporte: cuántos, con teléfono, con WhatsApp, por plan. */
function resumirSociosRecuperar(filas) {
  const porPlan = new Map();
  let conTelefono = 0;
  let conWhatsapp = 0;
  let conContacto = 0;
  for (const f of filas || []) {
    if (f.contacto) conContacto++;
    if (String(f.telefono || "").trim() !== "") conTelefono++;
    if (f.whatsapp) conWhatsapp++;
    porPlan.set(f.planNombre, (porPlan.get(f.planNombre) || 0) + 1);
  }
  return {
    total: (filas || []).length,
    conTelefono,
    conWhatsapp,
    conContacto,
    porPlan: [...porPlan.entries()]
      .map(([planNombre, cantidad]) => ({ planNombre, cantidad }))
      .sort((a, b) => b.cantidad - a.cantidad),
  };
}

/** Contactados y vueltos en `dias` días, con el porcentaje (entero). */
function armarSeguimiento({ dias, contactados, volvieron }) {
  return {
    dias,
    contactados,
    volvieron,
    porcentaje: contactados > 0 ? Math.round((volvieron / contactados) * 100) : null,
  };
}

module.exports = {
  armarSeguimiento,
  DIAS_DESDE_DEFAULT,
  DIAS_HASTA_DEFAULT,
  parseRangoDias,
  resumirSociosRecuperar,
};
