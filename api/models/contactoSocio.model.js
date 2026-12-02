// Contactos con socios para recuperar (tabla contactosocio, migración 031).
//
// REGLA: el contacto que cuenta para un socio de la lista es el de su último
// vencimiento en adelante (contactosociofecha::date >= fin de su última
// cobertura; el mismo día del vencimiento también, para la lista con 0
// días). Un contacto de una baja anterior, que ya se recuperó, no cuenta
// para la baja actual. sqlUltimoContacto la aplica igual en la lista
// y en la respuesta al registrar un contacto.
//
// Los alias llevan prefijo contacto_ porque config/db.js renombra los que
// coinciden con nombres de columnas conocidas.
const db = require("../config/db");

const consultar = (sql, params) =>
  new Promise((resolve, reject) => {
    db.query(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });

/**
 * JOINs que agregan contacto_veces, contacto_fecha (YYYY-MM-DD HH24:MI),
 * contacto_usuario y contacto_usuario_nombre de los contactos posteriores al
 * vencimiento `fin`.
 * @param {string} cliente  expresión SQL con el ClienteId
 * @param {string} fin      expresión SQL con la fecha del último vencimiento
 */
function sqlUltimoContacto(cliente, fin) {
  return `
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS contacto_veces
        FROM contactosocio cs
       WHERE cs.ClienteId = ${cliente} AND cs.ContactoSocioFecha::date >= ${fin}
    ) kv ON true
    LEFT JOIN LATERAL (
      SELECT to_char(cs.ContactoSocioFecha, 'YYYY-MM-DD HH24:MI') AS contacto_fecha,
             cs.UsuarioId AS contacto_usuario,
             TRIM(COALESCE(us.UsuarioNombre, '') || ' ' || COALESCE(us.UsuarioApellido, '')) AS contacto_usuario_nombre
        FROM contactosocio cs
        LEFT JOIN usuario us ON us.UsuarioId = cs.UsuarioId
       WHERE cs.ClienteId = ${cliente} AND cs.ContactoSocioFecha::date >= ${fin}
       ORDER BY cs.ContactoSocioFecha DESC, cs.ContactoSocioId DESC
       LIMIT 1
    ) ku ON true`;
}

/** Fila con las columnas de sqlUltimoContacto → { fecha, usuario, usuarioNombre, veces } o null. */
function contactoDeFila(f) {
  const veces = Number(f.contacto_veces) || 0;
  if (!veces) return null;
  return {
    fecha: f.contacto_fecha,
    usuario: f.contacto_usuario,
    usuarioNombre: f.contacto_usuario_nombre || f.contacto_usuario || "",
    veces,
  };
}

/**
 * Registra que `usuarioId` le escribió al cliente.
 * @returns {Promise<{existe: false} | {existe: true, contacto: object|null}>}
 *   contacto es el que se muestra en la lista; null si ya no cuenta (por
 *   ejemplo, renovó entre que se cargó la lista y el click: el contacto
 *   igual queda guardado).
 */
async function registrar(clienteId, usuarioId) {
  const existe = await consultar("SELECT 1 FROM clientes WHERE ClienteId = ?", [clienteId]);
  if (!existe.length) return { existe: false };
  await consultar(
    "INSERT INTO contactosocio (ClienteId, UsuarioId) VALUES (?, ?)",
    [clienteId, usuarioId ?? null]
  );
  const [f] = await consultar(
    `SELECT kv.contacto_veces, ku.contacto_fecha, ku.contacto_usuario, ku.contacto_usuario_nombre
       FROM (SELECT ?::int AS cliente_id,
                    COALESCE((SELECT MAX(s.SuscripcionFechaFin) FROM suscripcion s
                               WHERE s.ClienteId = ? AND s.SuscripcionEstado <> 'C'),
                             DATE '1900-01-01') AS fin) b
       ${sqlUltimoContacto("b.cliente_id", "b.fin")}`,
    [clienteId, clienteId]
  );
  return { existe: true, contacto: contactoDeFila(f) };
}

/**
 * De los clientes contactados desde `desde` (fecha), cuántos pagaron algo
 * desde el día de su primer contacto en ese período. Por día: un pago del
 * mismo día del contacto cuenta aunque haya sido antes de escribirle.
 */
async function seguimiento(desde) {
  const [f] = await consultar(
    `WITH c AS (
       SELECT ClienteId, MIN(ContactoSocioFecha)::date AS primero
         FROM contactosocio
        WHERE ContactoSocioFecha::date >= ?::date
        GROUP BY ClienteId
     )
     SELECT COUNT(*)::int AS contacto_contactados,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1
                FROM pago p
                JOIN suscripcion s ON s.SuscripcionId = p.SuscripcionId
               WHERE s.ClienteId = c.ClienteId
                 AND s.SuscripcionEstado <> 'C'
                 AND p.PagoFecha >= c.primero
            ))::int AS contacto_volvieron
       FROM c`,
    [desde]
  );
  return {
    contactados: Number(f.contacto_contactados) || 0,
    volvieron: Number(f.contacto_volvieron) || 0,
  };
}

module.exports = { sqlUltimoContacto, contactoDeFila, registrar, seguimiento };
