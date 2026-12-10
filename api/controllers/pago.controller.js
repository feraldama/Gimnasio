const Pago = require("../models/pago.model");
const db = require("../config/db");
const { todayLocalISO, addDaysLocal } = require("../utils/dateUtils");
const { PAGO_TIPOS, getTipoGastoGrupoId, getLabel } = require("../constants/pagoTipos");
const { calcularEstadoPorFechas } = require("../utils/suscripcionEstado");
const { sendError, esClaveForaneaEnUso } = require("../utils/errors");
const { obtenerHoraCorte } = require("../utils/diaOperativo");
const { normalizeRegistroFecha } = require("../utils/registroFecha");
const { anularPagoVinculadoTx } = require("../models/correccionCaja.model");
const { contexto } = require("../utils/contextoCorreccion");
const { validarMotivo } = require("../utils/correccionCaja");
const Suscripcion = require("../models/suscripcion.model");
const { respuestaSuperpuesta, confirmado } = require("../utils/suscripcionSuperpuesta");

/**
 * Reglas de negocio para cobrar sobre una suscripción (dentro de la
 * transacción del pago). Se ejecuta ANTES de insertar el/los pago(s).
 *   - No se cobra sobre suscripciones canceladas (C) ni suspendidas (S).
 *   - No se permite saldo a favor: el total pagado no puede superar el precio
 *     del plan (sólo se aplica cuando el plan tiene precio > 0; los planes con
 *     precio 0 se consideran "sin costo" y no se topan).
 * `montoNuevo` es el monto (o suma del lote) que se está por cobrar.
 * Devuelve { ok: true } o { ok: false, status, message }. NO hace rollback:
 * eso queda a cargo del caller para mantener el control de la transacción.
 */
async function validarCobroSuscripcion(connection, suscripcionId, montoNuevo) {
  const [rows] = await connection.query(
    `SELECT s.SuscripcionEstado,
            COALESCE(p.PlanPrecio, 0) AS PlanPrecio,
            COALESCE(
              (SELECT SUM(PagoMonto) FROM pago WHERE SuscripcionId = s.SuscripcionId),
              0
            ) AS TotalPagado
     FROM suscripcion s
     LEFT JOIN plan p ON p.PlanId = s.PlanId
     WHERE s.SuscripcionId = ?`,
    [suscripcionId]
  );
  if (rows.length === 0) {
    return { ok: false, status: 404, message: "Suscripción no encontrada" };
  }
  const estado = rows[0].SuscripcionEstado;
  if (estado === "C" || estado === "S") {
    return {
      ok: false,
      status: 409,
      message: "No se puede cobrar sobre una suscripción cancelada o suspendida",
    };
  }
  const precio = Number(rows[0].PlanPrecio) || 0;
  const pagado = Number(rows[0].TotalPagado) || 0;
  if (precio > 0 && pagado + Number(montoNuevo) > precio) {
    const restante = Math.max(0, precio - pagado);
    return {
      ok: false,
      status: 400,
      message:
        `El pago excede el precio del plan. No se permite saldo a favor ` +
        `(máximo a cobrar: ${restante}).`,
    };
  }
  return { ok: true };
}
// Exportado para tests (no se usa como ruta).
exports.validarCobroSuscripcion = validarCobroSuscripcion;

exports.getAll = async (req, res) => {
  const limit = parseInt(req.query.limit) || 10;
  const page = parseInt(req.query.page) || 1;
  const offset = (page - 1) * limit;
  const sortBy = req.query.sortBy || "PagoId";
  const sortOrder = req.query.sortOrder || "ASC";
  try {
    const result = await Pago.getAllPaginated(limit, offset, sortBy, sortOrder);
    res.json({
      data: result.pagos,
      pagination: {
        totalItems: result.total,
        totalPages: Math.ceil(result.total / limit),
        currentPage: page,
        itemsPerPage: limit,
      },
    });
  } catch (error) {
    sendError(res, error, 500);
  }
};

exports.getById = async (req, res) => {
  try {
    const pago = await Pago.getById(req.params.id);
    if (!pago) {
      return res.status(404).json({ message: "Pago no encontrado" });
    }
    res.json(pago);
  } catch (error) {
    sendError(res, error, 500);
  }
};

// Crea N pagos atómicamente (multi-método: CO + PO + TR sobre la misma suscripción).
// Resuelve el rollback parcial cuando el frontend hacía un loop de N llamadas
// a POST /pagos: si el segundo fallaba, el primero quedaba creado.
//
// Body esperado:
//   {
//     pagos: [ { PagoMonto, PagoTipo, PagoFecha? }, ... ],
//     // Para vincular a una suscripción existente:
//     SuscripcionId?: number,
//     // O para crear la suscripción en el mismo lote:
//     ClienteId?, PlanId?, SuscripcionFechaInicio?, SuscripcionFechaFin?
//   }
exports.createLote = async (req, res) => {
  if (!Array.isArray(req.body.pagos) || req.body.pagos.length === 0) {
    return res
      .status(400)
      .json({ message: "Se requiere al menos un pago en el lote" });
  }
  if (!req.user?.id) {
    return res.status(401).json({ message: "Usuario no autenticado" });
  }
  const usuarioId = req.user.id;
  const pagos = req.body.pagos;

  // Validación previa (sin tocar BD): todos los pagos deben tener monto > 0
  // y un PagoTipo del catálogo (CO/CR/PO/VO/TR). El check estricto contra
  // PAGO_TIPOS impide que llegue "XX" o algo inventado desde el cliente.
  for (const p of pagos) {
    const monto = Number(p.PagoMonto);
    if (!Number.isFinite(monto) || monto <= 0) {
      return res
        .status(400)
        .json({ message: "Todos los pagos deben tener un monto mayor a cero" });
    }
    if (!p.PagoTipo || !PAGO_TIPOS[p.PagoTipo]) {
      return res.status(400).json({
        message: `PagoTipo inválido: ${p.PagoTipo ?? "(vacío)"}`,
      });
    }
  }

  const connection = await db.promise().getConnection();
  try {
    await connection.beginTransaction();

    let suscripcionId = req.body.SuscripcionId;
    const crearSuscripcion =
      !suscripcionId && req.body.ClienteId && req.body.PlanId;

    if (crearSuscripcion) {
      // Traer también modalidad + cupo de clases. Sin esto, una renovación
      // de plan CLASES dejaba SuscripcionClasesRestantes en 0 (default) y el
      // alumno no podía entrar al gym aunque acabase de pagar.
      const [planRows] = await connection.query(
        "SELECT PlanDuracion, PlanModalidad, PlanCantidadClases FROM plan WHERE PlanId = ?",
        [req.body.PlanId]
      );
      if (planRows.length === 0) {
        await connection.rollback();
        return res.status(400).json({ message: "Plan no encontrado" });
      }
      const plan = planRows[0];

      let fechaInicio;
      let fechaFin;
      if (req.body.SuscripcionFechaInicio && req.body.SuscripcionFechaFin) {
        fechaInicio = req.body.SuscripcionFechaInicio;
        fechaFin = req.body.SuscripcionFechaFin;
      } else {
        fechaInicio = todayLocalISO();
        fechaFin = addDaysLocal(fechaInicio, plan.PlanDuracion || 30);
      }

      // Cupo: sólo aplica a modalidad CLASES; para MENSUAL/OPEN queda 0.
      const clasesRestantes =
        plan.PlanModalidad === "CLASES" ? plan.PlanCantidadClases || 0 : 0;

      if (!confirmado(req.body)) {
        const existente = await Suscripcion.buscarSuperpuesta(connection, {
          clienteId: req.body.ClienteId,
          planId: req.body.PlanId,
          inicio: fechaInicio,
          fin: fechaFin,
        });
        if (existente) {
          await connection.rollback();
          return res.status(409).json(respuestaSuperpuesta(existente));
        }
      }

      const [suscResult] = await connection.query(
        `INSERT INTO suscripcion
         (ClienteId, PlanId, SuscripcionFechaInicio, SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          req.body.ClienteId,
          req.body.PlanId,
          fechaInicio,
          fechaFin,
          calcularEstadoPorFechas(fechaInicio, fechaFin),
          clasesRestantes,
        ]
      );
      suscripcionId = suscResult.insertId;
    }

    if (!suscripcionId) {
      await connection.rollback();
      return res.status(400).json({
        message:
          "Se requiere SuscripcionId o ClienteId y PlanId para crear el lote",
      });
    }

    // Reglas de cobro: no cancelada/suspendida y sin saldo a favor.
    const montoLote = pagos.reduce((acc, p) => acc + Number(p.PagoMonto), 0);
    const valLote = await validarCobroSuscripcion(
      connection,
      suscripcionId,
      montoLote
    );
    if (!valLote.ok) {
      await connection.rollback();
      return res.status(valLote.status).json({ message: valLote.message });
    }

    const pagosCreados = [];
    for (const p of pagos) {
      const pagoFecha = p.PagoFecha || todayLocalISO();
      const [r] = await connection.query(
        "INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId) VALUES (?, ?, ?, ?, ?)",
        [suscripcionId, p.PagoMonto, p.PagoTipo, pagoFecha, usuarioId]
      );
      pagosCreados.push({
        PagoId: r.insertId,
        SuscripcionId: suscripcionId,
        PagoMonto: p.PagoMonto,
        PagoTipo: p.PagoTipo,
        PagoFecha: pagoFecha,
        PagoUsuarioId: usuarioId,
      });
    }

    // Estado de caja del usuario (una sola vez para todo el lote)
    const [aperturas] = await connection.query(
      `SELECT RegistroDiarioCajaId, CajaId FROM registrodiariocaja
       WHERE UsuarioId = ? AND TipoGastoId = 2 AND TipoGastoGrupoId = 2
       ORDER BY RegistroDiarioCajaId DESC LIMIT 1`,
      [usuarioId]
    );
    const apertura = aperturas[0];
    let cajaAbierta = false;
    if (apertura?.CajaId) {
      const [cierres] = await connection.query(
        `SELECT RegistroDiarioCajaId FROM registrodiariocaja
         WHERE UsuarioId = ? AND TipoGastoId = 1 AND TipoGastoGrupoId = 2
         ORDER BY RegistroDiarioCajaId DESC LIMIT 1`,
        [usuarioId]
      );
      const cierreId = cierres[0]?.RegistroDiarioCajaId || 0;
      cajaAbierta = apertura.RegistroDiarioCajaId > cierreId;
    }

    if (cajaAbierta) {
      // Un movimiento por método (para que el detalle quede legible en el reporte de caja)
      let totalEfectivo = 0;
      for (const [idx, p] of pagos.entries()) {
        const tipoGastoGrupoId = getTipoGastoGrupoId(p.PagoTipo);
        const detalle = `Pago suscripción #${suscripcionId} - ${getLabel(p.PagoTipo)}`;
        await connection.query(
          `INSERT INTO registrodiariocaja
           (CajaId, RegistroDiarioCajaFecha, TipoGastoId, TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId, PagoId)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            apertura.CajaId,
            // Fecha del pago con la hora real del cobro: con sólo la fecha
            // quedaba a las 00:00 y no se podía ubicar en el día de trabajo
            // (utils/diaOperativo.js).
            normalizeRegistroFecha(p.PagoFecha || todayLocalISO()),
            2,
            tipoGastoGrupoId,
            detalle,
            p.PagoMonto,
            usuarioId,
            pagosCreados[idx].PagoId,
          ]
        );
        if (p.PagoTipo === "CO") totalEfectivo += Number(p.PagoMonto);
      }
      // Sólo la porción de efectivo (CO) ingresa al cajón. POS/TR/Voucher
      // quedan registrados en planilla pero NO suman a Caja.CajaMonto.
      if (totalEfectivo > 0) {
        await connection.query(
          "UPDATE Caja SET CajaMonto = CajaMonto + ? WHERE CajaId = ?",
          [totalEfectivo, apertura.CajaId]
        );
      }
    }

    await connection.commit();

    res.status(201).json({
      message:
        pagosCreados.length > 1
          ? `${pagosCreados.length} pagos creados exitosamente`
          : "Pago creado exitosamente",
      data: pagosCreados,
      suscripcionId,
      suscripcionCreada: crearSuscripcion,
    });
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackErr) {
      console.error("Error en rollback:", rollbackErr);
    }
    console.error("Error en createLote:", error);
    sendError(res, error, 400);
  } finally {
    connection.release();
  }
};

exports.create = async (req, res) => {
  // Transacción atómica: si falla cualquier paso (creación de suscripción,
  // pago, registro de caja o actualización del monto), se revierte todo.
  // El UPDATE de caja usa `CajaMonto = CajaMonto + ?` para evitar la
  // race condition de leer-sumar-escribir cuando hay pagos concurrentes.
  const connection = await db.promise().getConnection();
  try {
    await connection.beginTransaction();

    let suscripcionId = req.body.SuscripcionId;
    const crearSuscripcion =
      !suscripcionId && req.body.ClienteId && req.body.PlanId;

    if (crearSuscripcion) {
      // Mismo tratamiento que createLote: incluir modalidad + cupo para
      // que la renovación CLASES quede con cupo poblado, no en 0.
      const [planRows] = await connection.query(
        "SELECT PlanDuracion, PlanModalidad, PlanCantidadClases FROM plan WHERE PlanId = ?",
        [req.body.PlanId]
      );
      if (planRows.length === 0) {
        await connection.rollback();
        return res.status(400).json({ message: "Plan no encontrado" });
      }
      const plan = planRows[0];

      let fechaInicio;
      let fechaFin;
      if (req.body.SuscripcionFechaInicio && req.body.SuscripcionFechaFin) {
        fechaInicio = req.body.SuscripcionFechaInicio;
        fechaFin = req.body.SuscripcionFechaFin;
      } else {
        fechaInicio = todayLocalISO();
        fechaFin = addDaysLocal(fechaInicio, plan.PlanDuracion || 30);
      }

      const clasesRestantes =
        plan.PlanModalidad === "CLASES" ? plan.PlanCantidadClases || 0 : 0;

      if (!confirmado(req.body)) {
        const existente = await Suscripcion.buscarSuperpuesta(connection, {
          clienteId: req.body.ClienteId,
          planId: req.body.PlanId,
          inicio: fechaInicio,
          fin: fechaFin,
        });
        if (existente) {
          await connection.rollback();
          return res.status(409).json(respuestaSuperpuesta(existente));
        }
      }

      const [suscResult] = await connection.query(
        `INSERT INTO suscripcion
         (ClienteId, PlanId, SuscripcionFechaInicio, SuscripcionFechaFin, SuscripcionEstado, SuscripcionClasesRestantes)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          req.body.ClienteId,
          req.body.PlanId,
          fechaInicio,
          fechaFin,
          calcularEstadoPorFechas(fechaInicio, fechaFin),
          clasesRestantes,
        ]
      );
      suscripcionId = suscResult.insertId;
    }

    if (!suscripcionId) {
      await connection.rollback();
      return res.status(400).json({
        message:
          "Se requiere SuscripcionId o ClienteId y PlanId para crear el pago",
      });
    }

    if (!req.user?.id) {
      await connection.rollback();
      return res.status(401).json({ message: "Usuario no autenticado" });
    }
    const pagoUsuarioId = req.user.id;
    const pagoFecha = req.body.PagoFecha || todayLocalISO();
    const pagoMontoRaw = Number(req.body.PagoMonto);
    const pagoTipo = req.body.PagoTipo;

    // Validar monto y tipo antes del INSERT. `createLote` lo hace antes del
    // bucle; el create single no lo hacía y dejaba pasar negativos o tipos
    // como "XX" — quedaban en BD y rompían los reportes después.
    if (!Number.isFinite(pagoMontoRaw) || pagoMontoRaw <= 0) {
      await connection.rollback();
      return res
        .status(400)
        .json({ message: "PagoMonto debe ser un número mayor a cero" });
    }
    if (!pagoTipo || !PAGO_TIPOS[pagoTipo]) {
      await connection.rollback();
      return res.status(400).json({
        message: `PagoTipo inválido: ${pagoTipo ?? "(vacío)"}`,
      });
    }
    const pagoMonto = Math.round(pagoMontoRaw);

    // Reglas de cobro: no cancelada/suspendida y sin saldo a favor.
    const valPago = await validarCobroSuscripcion(
      connection,
      suscripcionId,
      pagoMonto
    );
    if (!valPago.ok) {
      await connection.rollback();
      return res.status(valPago.status).json({ message: valPago.message });
    }

    const [pagoResult] = await connection.query(
      "INSERT INTO pago (SuscripcionId, PagoMonto, PagoTipo, PagoFecha, PagoUsuarioId) VALUES (?, ?, ?, ?, ?)",
      [suscripcionId, pagoMonto, pagoTipo, pagoFecha, pagoUsuarioId]
    );
    const pagoId = pagoResult.insertId;

    // Estado de apertura del usuario (inline para mantener todo en la transacción)
    const [aperturas] = await connection.query(
      `SELECT RegistroDiarioCajaId, CajaId FROM registrodiariocaja
       WHERE UsuarioId = ? AND TipoGastoId = 2 AND TipoGastoGrupoId = 2
       ORDER BY RegistroDiarioCajaId DESC LIMIT 1`,
      [pagoUsuarioId]
    );
    const apertura = aperturas[0];
    let cajaAbierta = false;
    if (apertura?.CajaId) {
      const [cierres] = await connection.query(
        `SELECT RegistroDiarioCajaId FROM registrodiariocaja
         WHERE UsuarioId = ? AND TipoGastoId = 1 AND TipoGastoGrupoId = 2
         ORDER BY RegistroDiarioCajaId DESC LIMIT 1`,
        [pagoUsuarioId]
      );
      const cierreId = cierres[0]?.RegistroDiarioCajaId || 0;
      cajaAbierta = apertura.RegistroDiarioCajaId > cierreId;
    }

    if (cajaAbierta) {
      const tipoGastoGrupoId = getTipoGastoGrupoId(pagoTipo);
      const detalle = `Pago suscripción #${suscripcionId} - ${getLabel(pagoTipo)}`;

      await connection.query(
        `INSERT INTO registrodiariocaja
         (CajaId, RegistroDiarioCajaFecha, TipoGastoId, TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId, PagoId)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          apertura.CajaId,
          normalizeRegistroFecha(pagoFecha), // con hora real, ver pago.create
          2,
          tipoGastoGrupoId,
          detalle,
          pagoMonto,
          pagoUsuarioId,
          pagoId,
        ]
      );

      // Sólo el efectivo (CO) ingresa al cajón físico. POS / Transferencia /
      // Voucher / Crédito quedan registrados en planilla pero NO suman a
      // Caja.CajaMonto (igual criterio que venta.controller). UPDATE atómico
      // para evitar race conditions entre pagos concurrentes.
      if (pagoTipo === "CO") {
        await connection.query(
          "UPDATE Caja SET CajaMonto = CajaMonto + ? WHERE CajaId = ?",
          [pagoMonto, apertura.CajaId]
        );
      }
    }

    await connection.commit();

    // Recuperar el pago completo (con JOIN a cliente) para devolverlo al cliente.
    // Se hace fuera de la transacción porque ya fue confirmada.
    const pago = await Pago.getById(pagoId);

    res.status(201).json({
      message: "Pago creado exitosamente",
      data: pago,
      suscripcionCreada: crearSuscripcion,
    });
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackErr) {
      console.error("Error en rollback:", rollbackErr);
    }
    console.error("Error al crear pago:", error);
    sendError(res, error, 400);
  } finally {
    connection.release();
  }
};

exports.update = async (req, res) => {
  try {
    // Preservar el PagoUsuarioId original: representa quién cobró,
    // no quién edita. No se debe sobrescribir desde el body.
    const pagoExistente = await Pago.getById(req.params.id);
    if (!pagoExistente) {
      return res.status(404).json({ message: "Pago no encontrado" });
    }
    const pagoData = {
      ...req.body,
      PagoUsuarioId: pagoExistente.PagoUsuarioId,
    };
    const pago = await Pago.update(req.params.id, pagoData);
    if (!pago) {
      return res.status(404).json({ message: "Pago no encontrado" });
    }
    res.json({ message: "Pago actualizado exitosamente", data: pago });
  } catch (error) {
    sendError(res, error, 400);
  }
};

exports.delete = async (req, res) => {
  // Anulación transaccional.
  //
  // Pago con su movimiento de caja vinculado (PagoId, migración 023): se
  // borra el movimiento del turno donde está y, sólo si ese turno sigue
  // abierto, se descuenta el efectivo del cajón (models/correccionCaja.model).
  // Antes se registraba un egreso en la caja abierta HOY de quien anulaba, y
  // la diferencia de un cobro de ayer terminaba en el cierre de hoy.
  //
  // Pago sin movimiento vinculado (datos viejos que no se pudieron vincular):
  // comportamiento anterior — egreso en la caja abierta del usuario que anula.
  //
  // Mismas reglas que Corrección de caja: motivo obligatorio, plazo y
  // supervisor para turnos cerrados. La ruta exige PAGOS eliminar, que
  // alcanza para el propio turno abierto. Sin vínculo: sólo un supervisor.
  if (!req.user?.id) {
    return res.status(401).json({ message: "Usuario no autenticado" });
  }
  const usuarioId = req.user.id;
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });

  const connection = await db.promise().getConnection();
  try {
    await connection.beginTransaction();
    const ctx = await contexto(connection, req.user, { puedeEditarPropio: true });

    const vinculado = await anularPagoVinculadoTx(connection, {
      pagoId: Number(req.params.id),
      motivo: v.motivo,
      usuarioId,
      autorizar: ctx.autorizar,
    });
    if (vinculado) {
      await connection.commit();
      return res.json({ message: "Pago anulado y caja ajustada exitosamente" });
    }

    const [pagoRows] = await connection.query(
      "SELECT * FROM pago WHERE PagoId = ?",
      [req.params.id]
    );
    if (pagoRows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ message: "Pago no encontrado" });
    }
    const pago = pagoRows[0];
    const permiso = ctx.autorizar(null);
    if (!permiso.ok) {
      await connection.rollback();
      return res.status(permiso.status).json({ message: permiso.message });
    }

    const [aperturas] = await connection.query(
      `SELECT RegistroDiarioCajaId, CajaId FROM registrodiariocaja
       WHERE UsuarioId = ? AND TipoGastoId = 2 AND TipoGastoGrupoId = 2
       ORDER BY RegistroDiarioCajaId DESC LIMIT 1`,
      [usuarioId]
    );
    const apertura = aperturas[0];
    let cajaAbierta = false;
    if (apertura?.CajaId) {
      const [cierres] = await connection.query(
        `SELECT RegistroDiarioCajaId FROM registrodiariocaja
         WHERE UsuarioId = ? AND TipoGastoId = 1 AND TipoGastoGrupoId = 2
         ORDER BY RegistroDiarioCajaId DESC LIMIT 1`,
        [usuarioId]
      );
      const cierreId = cierres[0]?.RegistroDiarioCajaId || 0;
      cajaAbierta = apertura.RegistroDiarioCajaId > cierreId;
    }

    if (!cajaAbierta) {
      await connection.rollback();
      return res.status(400).json({
        message:
          "Debe tener una caja aperturada para anular un pago (se registra el ajuste contable).",
      });
    }

    const tipoGastoGrupoId = getTipoGastoGrupoId(pago.PagoTipo);
    // `registrodiariocajadetalle` es VARCHAR(50). El formato anterior podía
    // pasarse cuando IDs y método combinados superaban 50. Acá truncamos
    // defensivamente. El detalle es sólo para leer: lo que marca el egreso
    // como anulación (y no como gasto) es AnulaPagoId (migración 029), que
    // sigue valiendo aunque después alguien edite el detalle.
    const detalleRaw = `Anul. pago #${pago.PagoId} ${getLabel(pago.PagoTipo)}`;
    const detalle = detalleRaw.length > 50 ? detalleRaw.slice(0, 50) : detalleRaw;

    // TipoGastoId 1 = egreso: contrapartida del ingreso original
    await connection.query(
      `INSERT INTO registrodiariocaja
       (CajaId, RegistroDiarioCajaFecha, TipoGastoId, TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto, UsuarioId, AnulaPagoId)
       VALUES (?, NOW(), ?, ?, ?, ?, ?, ?)`,
      [apertura.CajaId, 1, tipoGastoGrupoId, detalle, pago.PagoMonto, usuarioId, pago.PagoId]
    );

    // Espejo del fix de pago.create: sólo Contado afecta el cajón físico.
    // Si el pago original fue POS/Voucher/Transferencia/Crédito, el efectivo
    // nunca entró a Caja, así que la anulación tampoco lo saca.
    if (pago.PagoTipo === "CO") {
      await connection.query(
        "UPDATE Caja SET CajaMonto = CajaMonto - ? WHERE CajaId = ?",
        [pago.PagoMonto, apertura.CajaId]
      );
    }

    await connection.query("DELETE FROM pago WHERE PagoId = ?", [
      req.params.id,
    ]);

    await connection.commit();
    res.json({ message: "Pago anulado y caja ajustada exitosamente" });
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackErr) {
      console.error("Error en rollback:", rollbackErr);
    }
    if (error?.status) {
      return res.status(error.status).json({ message: error.message });
    }
    if (esClaveForaneaEnUso(error)) {
      return res.status(400).json({
        message:
          "No se puede eliminar el pago porque tiene registros asociados.",
      });
    }
    console.error("Error al anular pago:", error);
    sendError(res, error, 500);
  } finally {
    connection.release();
  }
};

exports.getByClienteId = async (req, res) => {
  try {
    const pagos = await Pago.getByClienteId(req.params.clienteId);
    res.json({ data: pagos });
  } catch (error) {
    sendError(res, error, 500);
  }
};

exports.getReporte = async (req, res) => {
  try {
    const { fechaDesde, fechaHasta } = req.query;
    if (!fechaDesde || !fechaHasta) {
      return res
        .status(400)
        .json({ message: "Se requieren fechaDesde y fechaHasta" });
    }
    const agruparPor = ["dia", "semana", "mes"].includes(req.query.agruparPor)
      ? req.query.agruparPor
      : "dia";
    const horaCorte = await obtenerHoraCorte();
    const reporte = await Pago.getReporte(
      fechaDesde,
      fechaHasta,
      agruparPor,
      horaCorte
    );
    res.json({ data: reporte, agruparPor, fechaDesde, fechaHasta, horaCorte });
  } catch (error) {
    sendError(res, error, 500);
  }
};

exports.searchPagos = async (req, res) => {
  try {
    const { q: searchTerm } = req.query;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;
    const sortBy = req.query.sortBy || "PagoId";
    const sortOrder = req.query.sortOrder || "ASC";

    if (!searchTerm || searchTerm.trim() === "") {
      return res
        .status(400)
        .json({ error: "El término de búsqueda no puede estar vacío" });
    }

    const result = await Pago.searchPagos(
      searchTerm,
      limit,
      offset,
      sortBy,
      sortOrder
    );

    res.json({
      data: result.pagos,
      pagination: {
        totalItems: result.total,
        totalPages: Math.ceil(result.total / limit),
        currentPage: page,
        itemsPerPage: limit,
      },
    });
  } catch (error) {
    res.status(500).json({ error: "Error al buscar pagos" });
  }
};
