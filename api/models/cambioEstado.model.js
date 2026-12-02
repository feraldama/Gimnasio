// Historial de cambios de estado hechos a mano (tabla cambioestado, migración
// 030). Qué cuenta como cancelación, eliminación o reactivación: ver
// utils/cambioEstado.js.
//
// Todo corre con la conexión de la transacción que hace el cambio: la foto se
// toma con FOR UPDATE antes de escribir y el registro se agrega antes del
// COMMIT, así el historial no queda a medias si el cambio falla.
//
// Los alias de las consultas van con prefijo snap_ porque config/db.js
// renombra los nombres que coinciden con columnas conocidas (plan, cancha).
const db = require("../config/db");
const { sqlDiaOperativo } = require("../utils/diaOperativo");
const { debeRegistrar } = require("../utils/cambioEstado");

/** Foto de suscripciones por id, bloqueadas para el cambio. Map id → foto. */
async function fotosSuscripcionTx(conn, ids) {
  if (!ids.length) return new Map();
  const [rows] = await conn.query(
    `SELECT s.SuscripcionId AS snap_id,
            s.SuscripcionEstado AS snap_estado,
            s.SuscripcionFechaInicio::text AS snap_inicio,
            s.SuscripcionFechaFin::text AS snap_fin,
            TRIM(COALESCE(c.ClienteNombre, '') || ' ' || COALESCE(c.ClienteApellido, '')) AS snap_cliente,
            p.PlanNombre AS snap_plan
       FROM suscripcion s
       LEFT JOIN clientes c ON c.ClienteId = s.ClienteId
       LEFT JOIN plan p ON p.PlanId = s.PlanId
      WHERE s.SuscripcionId IN (${ids.map(() => "?").join(",")})
      FOR UPDATE OF s`,
    ids
  );
  return new Map(
    rows.map((r) => [
      Number(r.snap_id),
      {
        estado: r.snap_estado,
        datos: {
          cliente: r.snap_cliente || null,
          plan: r.snap_plan || null,
          inicio: r.snap_inicio ? String(r.snap_inicio).slice(0, 10) : null,
          fin: r.snap_fin ? String(r.snap_fin).slice(0, 10) : null,
        },
      },
    ])
  );
}

/** Foto de reservas por id, bloqueadas para el cambio. Map id → foto. */
async function fotosReservaTx(conn, ids) {
  if (!ids.length) return new Map();
  const [rows] = await conn.query(
    `SELECT r.CanchaReservaId AS snap_id,
            r.CanchaReservaEstado AS snap_estado,
            r.CanchaReservaFecha::text AS snap_fecha,
            to_char(r.CanchaReservaHoraInicio, 'YYYY-MM-DD HH24:MI') AS snap_ini,
            to_char(r.CanchaReservaHoraFin, 'YYYY-MM-DD HH24:MI') AS snap_fin,
            r.CanchaReservaMonto AS snap_monto,
            COALESCE(
              NULLIF(TRIM(r.CanchaReservaCliente), ''),
              NULLIF(TRIM(COALESCE(c.ClienteNombre, '') || ' ' || COALESCE(c.ClienteApellido, '')), '')
            ) AS snap_cliente,
            k.CanchaNombre AS snap_cancha
       FROM cancha_reserva r
       LEFT JOIN clientes c ON c.ClienteId = r.ClienteId
       LEFT JOIN cancha k ON k.CanchaId = r.CanchaId
      WHERE r.CanchaReservaId IN (${ids.map(() => "?").join(",")})
      FOR UPDATE OF r`,
    ids
  );
  return new Map(
    rows.map((r) => [
      Number(r.snap_id),
      {
        estado: r.snap_estado,
        datos: {
          cliente: r.snap_cliente || null,
          cancha: r.snap_cancha || null,
          fecha: r.snap_fecha ? String(r.snap_fecha).slice(0, 10) : null,
          horaInicio: r.snap_ini || null,
          horaFin: r.snap_fin || null,
          monto: r.snap_monto == null ? null : Number(r.snap_monto),
        },
      },
    ])
  );
}

/**
 * Agrega un cambio al historial si corresponde (debeRegistrar: no guarda los
 * cambios de vigencia por fechas de una suscripción).
 * @param {object} conn  conexión de la transacción del cambio
 */
async function registrarCambioTx(conn, { entidad, entidadId, antes, despues, usuarioId, datos }) {
  if (!debeRegistrar({ entidad, antes, despues })) return null;
  const [r] = await conn.query(
    `INSERT INTO cambioestado (UsuarioId, CambioEstadoEntidad, CambioEstadoEntidadId,
        CambioEstadoAntes, CambioEstadoDespues, CambioEstadoDatos)
     VALUES (?, ?, ?, ?, ?, ?::jsonb)`,
    [usuarioId ?? null, entidad, entidadId, antes ?? null, despues, JSON.stringify(datos ?? null)]
  );
  return r.insertId;
}

/** Cambios cuyo día de trabajo cae en [desde, hasta], para Control de caja. */
function cambiosEnRango(desde, hasta, horaCorte) {
  const dia = sqlDiaOperativo("c.CambioEstadoFecha", horaCorte);
  return new Promise((resolve, reject) => {
    db.query(
      `SELECT c.UsuarioId AS snap_usuario,
              to_char(c.CambioEstadoFecha, 'YYYY-MM-DD HH24:MI') AS snap_fecha,
              c.CambioEstadoEntidad AS snap_entidad,
              c.CambioEstadoEntidadId AS snap_entidad_id,
              c.CambioEstadoAntes AS snap_antes,
              c.CambioEstadoDespues AS snap_despues,
              c.CambioEstadoDatos AS snap_datos
         FROM cambioestado c
        WHERE ${dia} BETWEEN ?::date AND ?::date
        ORDER BY c.CambioEstadoId`,
      [desde, hasta],
      (err, rows) =>
        err
          ? reject(err)
          : resolve(
              rows.map((r) => ({
                usuarioId: r.snap_usuario,
                fecha: r.snap_fecha,
                entidad: r.snap_entidad,
                entidadId: Number(r.snap_entidad_id),
                antes: r.snap_antes,
                despues: r.snap_despues,
                datos:
                  typeof r.snap_datos === "string" ? JSON.parse(r.snap_datos) : r.snap_datos,
              }))
            )
    );
  });
}

module.exports = {
  fotosSuscripcionTx,
  fotosReservaTx,
  registrarCambioTx,
  cambiosEnRango,
};
