const db = require("../config/db");
const { escapeLike } = require("../utils/sql");
const { fotosReservaTx, registrarCambioTx } = require("./cambioEstado.model");
const { ELIMINADA } = require("../utils/cambioEstado");

// Columnas que se pueden editar de una reserva (update y el update con
// horario de canchaReserva.controller).
const COLUMNAS_EDITABLES = [
  "CanchaId",
  "ClienteId",
  "CanchaReservaCliente",
  "CanchaReservaFecha",
  "CanchaReservaHoraInicio",
  "CanchaReservaHoraFin",
  "CanchaReservaMonto",
  "CanchaReservaEstado",
  "CanchaReservaObservacion",
];

const CanchaReserva = {
  // Lista con datos del cliente y cancha embebidos. Usado en la tabla principal
  // y como base del reporte diario.
  getAllPaginated: (limit, offset, sortBy = "CanchaReservaFecha", sortOrder = "DESC") => {
    return new Promise((resolve, reject) => {
      const allowedSortFields = [
        "CanchaReservaId",
        "CanchaReservaFecha",
        "CanchaReservaMonto",
        "CanchaReservaEstado",
      ];
      const allowedSortOrders = ["ASC", "DESC"];
      const sortField = allowedSortFields.includes(sortBy)
        ? sortBy
        : "CanchaReservaFecha";
      const order = allowedSortOrders.includes(sortOrder.toUpperCase())
        ? sortOrder.toUpperCase()
        : "DESC";

      const sql = `
        SELECT r.*,
          ca.CanchaNombre,
          cl.ClienteNombre, cl.ClienteApellido
        FROM cancha_reserva r
        LEFT JOIN cancha ca ON r.CanchaId = ca.CanchaId
        LEFT JOIN clientes cl ON r.ClienteId = cl.ClienteId
        ORDER BY r.${sortField} ${order}, r.CanchaReservaHoraInicio DESC
        LIMIT ? OFFSET ?
      `;
      db.query(sql, [limit, offset], (err, rows) => {
        if (err) return reject(err);
        db.query(
          "SELECT COUNT(*) as total FROM cancha_reserva",
          (err, countResult) => {
            if (err) return reject(err);
            resolve({
              reservas: rows,
              total: countResult[0].total,
            });
          }
        );
      });
    });
  },

  // Devuelve todas las reservas en un rango [desde, hasta] (inclusivo).
  // Usado por la vista mensual del calendario para bucketing por día.
  getByRango: (desdeISO, hastaISO) => {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT r.*, ca.CanchaNombre, cl.ClienteNombre, cl.ClienteApellido,
               cl.ClienteTelefono
        FROM cancha_reserva r
        LEFT JOIN cancha ca ON r.CanchaId = ca.CanchaId
        LEFT JOIN clientes cl ON r.ClienteId = cl.ClienteId
        WHERE r.CanchaReservaFecha >= ?
          AND r.CanchaReservaFecha <= ?
        ORDER BY r.CanchaReservaFecha ASC, r.CanchaReservaHoraInicio ASC
      `;
      db.query(sql, [desdeISO, hastaISO], (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      });
    });
  },

  getByFecha: (fechaIso) => {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT r.*, ca.CanchaNombre, cl.ClienteNombre, cl.ClienteApellido
        FROM cancha_reserva r
        LEFT JOIN cancha ca ON r.CanchaId = ca.CanchaId
        LEFT JOIN clientes cl ON r.ClienteId = cl.ClienteId
        WHERE r.CanchaReservaFecha = ?
        ORDER BY r.CanchaReservaHoraInicio ASC
      `;
      db.query(sql, [fechaIso], (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      });
    });
  },

  getById: (id) => {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT r.*, ca.CanchaNombre, cl.ClienteNombre, cl.ClienteApellido
        FROM cancha_reserva r
        LEFT JOIN cancha ca ON r.CanchaId = ca.CanchaId
        LEFT JOIN clientes cl ON r.ClienteId = cl.ClienteId
        WHERE r.CanchaReservaId = ?
      `;
      db.query(sql, [id], (err, rows) => {
        if (err) return reject(err);
        resolve(rows.length ? rows[0] : null);
      });
    });
  },

  search: (term, limit, offset) => {
    return new Promise((resolve, reject) => {
      const searchValue = `%${escapeLike(term)}%`;
      const sql = `
        SELECT r.*, ca.CanchaNombre, cl.ClienteNombre, cl.ClienteApellido
        FROM cancha_reserva r
        LEFT JOIN cancha ca ON r.CanchaId = ca.CanchaId
        LEFT JOIN clientes cl ON r.ClienteId = cl.ClienteId
        WHERE r.CanchaReservaCliente LIKE ?
           OR cl.ClienteNombre LIKE ?
           OR cl.ClienteApellido LIKE ?
           OR ca.CanchaNombre LIKE ?
        ORDER BY r.CanchaReservaFecha DESC, r.CanchaReservaHoraInicio DESC
        LIMIT ? OFFSET ?
      `;
      db.query(
        sql,
        [searchValue, searchValue, searchValue, searchValue, limit, offset],
        (err, rows) => {
          if (err) return reject(err);
          const countSql = `
            SELECT COUNT(*) as total
            FROM cancha_reserva r
            LEFT JOIN clientes cl ON r.ClienteId = cl.ClienteId
            LEFT JOIN cancha ca ON r.CanchaId = ca.CanchaId
            WHERE r.CanchaReservaCliente LIKE ?
               OR cl.ClienteNombre LIKE ?
               OR cl.ClienteApellido LIKE ?
               OR ca.CanchaNombre LIKE ?
          `;
          db.query(
            countSql,
            [searchValue, searchValue, searchValue, searchValue],
            (err, c) => {
              if (err) return reject(err);
              resolve({
                reservas: rows,
                total: c[0]?.total || 0,
              });
            }
          );
        }
      );
    });
  },

  // Busca una reserva existente que se solape con el rango propuesto en la
  // misma cancha y misma fecha. Dos rangos [a1,a2] y [b1,b2] se solapan si
  // a1 < b2 AND a2 > b1. Excluye reservas canceladas ('X') y opcionalmente
  // la propia reserva al editar (excludeId).
  // Devuelve la primera reserva conflictiva con datos para mostrar al usuario,
  // o null si no hay conflicto.
  verificarConflicto: (data, excludeId = null) => {
    return new Promise((resolve, reject) => {
      const params = [
        data.CanchaId,
        data.CanchaReservaFecha,
        data.CanchaReservaHoraFin,
        data.CanchaReservaHoraInicio,
      ];
      let sql = `
        SELECT r.CanchaReservaId, r.CanchaReservaHoraInicio, r.CanchaReservaHoraFin,
               r.CanchaReservaCliente, r.CanchaReservaEstado,
               cl.ClienteNombre, cl.ClienteApellido
        FROM cancha_reserva r
        LEFT JOIN clientes cl ON cl.ClienteId = r.ClienteId
        WHERE r.CanchaId = ?
          AND r.CanchaReservaFecha = ?
          AND r.CanchaReservaEstado <> 'X'
          AND r.CanchaReservaHoraInicio < ?
          AND r.CanchaReservaHoraFin > ?
      `;
      if (excludeId) {
        sql += " AND r.CanchaReservaId <> ?";
        params.push(excludeId);
      }
      sql += " ORDER BY r.CanchaReservaHoraInicio LIMIT 1";
      db.query(sql, params, (err, rows) => {
        if (err) return reject(err);
        resolve(rows.length ? rows[0] : null);
      });
    });
  },

  create: (data) => {
    return new Promise((resolve, reject) => {
      const sql = `
        INSERT INTO cancha_reserva (
          CanchaId, ClienteId, CanchaReservaCliente,
          CanchaReservaFecha, CanchaReservaHoraInicio, CanchaReservaHoraFin,
          CanchaReservaMonto, CanchaReservaEstado, CanchaReservaObservacion, UsuarioId
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      const values = [
        data.CanchaId ?? 0,
        data.ClienteId ?? null,
        data.CanchaReservaCliente || "",
        data.CanchaReservaFecha,
        data.CanchaReservaHoraInicio,
        data.CanchaReservaHoraFin,
        data.CanchaReservaMonto ?? 0,
        data.CanchaReservaEstado || "R",
        data.CanchaReservaObservacion || "",
        data.UsuarioId || null,
      ];
      db.query(sql, values, (err, result) => {
        if (err) return reject(err);
        CanchaReserva.getById(result.insertId).then(resolve).catch(reject);
      });
    });
  },

  /**
   * Actualiza sin horario (sin chequeo de superposición). Si el estado
   * cambia (cancelar, reactivar) queda en el historial con quién lo hizo
   * (cambioestado, migración 030), en la misma transacción.
   * @param {string|null} usuarioId  usuario del token
   */
  update: async (id, data, usuarioId = null) => {
    const fields = [];
    const values = [];
    COLUMNAS_EDITABLES.forEach((c) => {
      if (data[c] !== undefined) {
        fields.push(`${c} = ?`);
        values.push(data[c]);
      }
    });
    if (fields.length === 0) return null;
    values.push(id);
    const conn = await db.promise().getConnection();
    try {
      await conn.beginTransaction();
      const foto = (await fotosReservaTx(conn, [Number(id)])).get(Number(id));
      if (!foto) {
        await conn.rollback();
        return null;
      }
      await conn.query(
        `UPDATE cancha_reserva SET ${fields.join(", ")} WHERE CanchaReservaId = ?`,
        values
      );
      if (data.CanchaReservaEstado !== undefined) {
        await registrarCambioTx(conn, {
          entidad: "RESERVA",
          entidadId: Number(id),
          antes: foto.estado,
          despues: data.CanchaReservaEstado,
          usuarioId,
          datos: foto.datos,
        });
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
    return CanchaReserva.getById(id);
  },

  /** Borra la reserva y deja en el historial quién y qué se borró. */
  delete: async (id, usuarioId = null) => {
    const conn = await db.promise().getConnection();
    try {
      await conn.beginTransaction();
      const foto = (await fotosReservaTx(conn, [Number(id)])).get(Number(id));
      if (!foto) {
        await conn.rollback();
        return false;
      }
      await conn.query("DELETE FROM cancha_reserva WHERE CanchaReservaId = ?", [id]);
      await registrarCambioTx(conn, {
        entidad: "RESERVA",
        entidadId: Number(id),
        antes: foto.estado,
        despues: ELIMINADA,
        usuarioId,
        datos: foto.datos,
      });
      await conn.commit();
      return true;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  },

  // Agrupa ingresos PAGADOS por dia del mes para el reporte diario de Cancha.
  // El backend usa esto y completa los dias faltantes con 0.
  ingresoPorDia: (anio, mes) => {
    return new Promise((resolve, reject) => {
      const sql = `
        SELECT EXTRACT(DAY FROM CanchaReservaFecha)::int AS dia,
               COALESCE(SUM(CanchaReservaMonto), 0)::bigint AS ingreso,
               COUNT(*)::int AS reservas
        FROM cancha_reserva
        WHERE EXTRACT(YEAR FROM CanchaReservaFecha)::int = ?
          AND EXTRACT(MONTH FROM CanchaReservaFecha)::int = ?
          AND CanchaReservaEstado = 'P'
        GROUP BY dia
        ORDER BY dia
      `;
      db.query(sql, [anio, mes], (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      });
    });
  },
};

CanchaReserva.COLUMNAS_EDITABLES = COLUMNAS_EDITABLES;

module.exports = CanchaReserva;
