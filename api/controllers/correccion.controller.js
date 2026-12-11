// Corrección de caja: ver turnos, ver un turno con sus ventas/cobros, y
// corregir (medio de cobro, anular venta, cargar venta o egreso faltante).
//
// Permisos (menú CORRECCIONCAJA, migración 023):
//   leer      → entrar a la pantalla (un cajero sólo ve sus propios turnos).
//   editar    → corregir movimientos de SU turno abierto.
//   eliminar  → supervisor: ver todos los turnos y corregir turnos cerrados
//               dentro del plazo CORRECCION_CAJA_DIAS (configuración, def. 7).
// Admin (UsuarioIsAdmin = 'S') es supervisor.
const db = require("../config/db");
const Correccion = require("../models/correccionCaja.model");
const { validarMotivo, validarEgresoFaltante, MEDIOS } = require("../utils/correccionCaja");
const { contexto, tienePermiso } = require("../utils/contextoCorreccion");
const { turnoDeApertura, registrosDelTurno } = require("../utils/turnoCaja");
const { validarTurnoPasado } = require("../utils/turnoPasado");
const {
  diferenciaAlCerrar,
  diferenciaActual,
  correccionDelDeclarado,
} = require("../utils/ticketCierre");
const { todayLocalISO } = require("../utils/dateUtils");
const { sendError } = require("../utils/errors");

const RE_FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;
// Tope de id para "turno abierto" en un BETWEEN: la columna es integer, un
// Number.MAX_SAFE_INTEGER no entra y Postgres rechaza la consulta.
const ID_MAX = 2147483647;

async function conConexion(fn) {
  const conn = await db.promise().getConnection();
  try {
    return await fn(conn);
  } finally {
    conn.release();
  }
}

async function enTransaccion(fn) {
  return conConexion(async (conn) => {
    await conn.beginTransaction();
    try {
      const r = await fn(conn);
      await conn.commit();
      return r;
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    }
  });
}

function responderError(res, error, contextoLog) {
  if (error?.status) {
    return res.status(error.status).json({ message: error.message });
  }
  console.error(contextoLog, error);
  return sendError(res, error, 500);
}

// GET /correcciones/turnos?fecha=YYYY-MM-DD
// Turnos que cerraron en la fecha, más los que siguen abiertos, con TODOS sus
// movimientos desde la apertura. No alcanza con un margen de días fijo (como
// /registrodiariocaja/rango): un turno puede quedar abierto varios días, y sin
// su apertura el cliente no lo puede armar. El cliente arma los totales con
// utils/cierreCaja.ts. Un cajero sólo recibe sus propios turnos.
exports.getTurnos = async (req, res) => {
  try {
    const fecha = req.query.fecha || todayLocalISO();
    if (!RE_FECHA_ISO.test(fecha)) {
      return res.status(400).json({ message: "Fecha inválida (YYYY-MM-DD)" });
    }
    const data = await conConexion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      const soloPropios = !ctx.esSupervisor;
      const filtroCierre = soloPropios ? "AND c.UsuarioId = ?" : "";
      const filtroApertura = soloPropios ? "AND a.UsuarioId = ?" : "";
      const params = [fecha];
      if (soloPropios) params.push(req.user.id);
      params.push(fecha);
      if (soloPropios) params.push(req.user.id);

      // Alias en snake_case a propósito: config/db.js sólo pasa a PascalCase las
      // columnas que salen directo de una tabla, no las calculadas (MAX, UNION).
      const [turnos] = await conn.query(
        `SELECT * FROM (
           SELECT (SELECT MAX(a.RegistroDiarioCajaId) FROM registrodiariocaja a
                   WHERE a.CajaId = c.CajaId AND a.UsuarioId = c.UsuarioId
                     AND a.TipoGastoId = 2 AND a.TipoGastoGrupoId = 2
                     AND a.RegistroDiarioCajaId < c.RegistroDiarioCajaId) AS ap_id,
                  c.RegistroDiarioCajaId AS ci_id, c.CajaId AS caja_id, c.UsuarioId AS usu_id
           FROM registrodiariocaja c
           WHERE c.TipoGastoId = 1 AND c.TipoGastoGrupoId = 2
             AND DATE(c.RegistroDiarioCajaFecha) = ?::date ${filtroCierre}
         ) cerrados
         WHERE ap_id IS NOT NULL
         UNION ALL
         SELECT a.RegistroDiarioCajaId AS ap_id, NULL::integer AS ci_id, a.CajaId AS caja_id, a.UsuarioId AS usu_id
         FROM registrodiariocaja a
         WHERE a.TipoGastoId = 2 AND a.TipoGastoGrupoId = 2
           AND DATE(a.RegistroDiarioCajaFecha) <= ?::date ${filtroApertura}
           AND NOT EXISTS (
             SELECT 1 FROM registrodiariocaja x
             WHERE x.CajaId = a.CajaId AND x.UsuarioId = a.UsuarioId
               AND x.TipoGastoId = 1 AND x.TipoGastoGrupoId = 2
               AND x.RegistroDiarioCajaId > a.RegistroDiarioCajaId
           )`,
        params
      );

      let registros = [];
      let correcciones = [];
      if (turnos.length) {
        // Misma regla que utils/turnoCaja.perteneceAlTurno.
        const conds = [];
        const p = [];
        for (const t of turnos) {
          conds.push(
            `(r.CajaId = ? AND r.UsuarioId = ? AND (r.AperturaRef = ? OR (r.AperturaRef IS NULL
               AND r.RegistroDiarioCajaId BETWEEN ? AND ?)))`
          );
          p.push(t.caja_id, t.usu_id, t.ap_id, t.ap_id, t.ci_id ?? ID_MAX);
        }
        [registros] = await conn.query(
          `SELECT r.*, c.CajaDescripcion, c.LocalId, u.UsuarioNombre
           FROM registrodiariocaja r
           LEFT JOIN caja c ON c.CajaId = r.CajaId
           LEFT JOIN usuario u ON u.UsuarioId = r.UsuarioId
           WHERE ${conds.join(" OR ")}
           ORDER BY r.RegistroDiarioCajaId ASC`,
          p
        );
        const ids = turnos.map((t) => t.ap_id);
        [correcciones] = await conn.query(
          `SELECT AperturaId, COUNT(*)::int AS cantidad
           FROM correccioncaja
           WHERE AperturaId IN (${ids.map(() => "?").join(", ")})
           GROUP BY AperturaId`,
          ids
        );
      }
      return {
        fecha,
        registros,
        correcciones,
        esSupervisor: ctx.esSupervisor,
        puedeEditarPropio: ctx.puedeEditarPropio,
        plazoDias: ctx.plazoDias,
        usuarioId: req.user.id,
      };
    });
    res.json(data);
  } catch (error) {
    responderError(res, error, "Error listando turnos para corrección:");
  }
};

// GET /correcciones/turno/:aperturaId/ticket
// Datos para reimprimir el ticket de cierre de un turno cerrado, igual al que
// imprime el cajero, más el ajuste de las correcciones hechas después del
// cierre (utils/ticketCierre.js) para mostrar el sobrante/faltante original.
// Lo puede pedir: el supervisor de corrección, quien lee REPORTES (botón del
// reporte "Cierre de caja por rango") o el cajero dueño del turno.
exports.getTicket = async (req, res) => {
  const aperturaId = Number(req.params.aperturaId);
  if (!Number.isInteger(aperturaId) || aperturaId <= 0) {
    return res.status(400).json({ message: "Turno inválido" });
  }
  try {
    const data = await conConexion(async (conn) => {
      const turno = await turnoDeApertura(conn, aperturaId);
      if (!turno) return null;
      const esAdmin = req.user?.isAdmin === "S";
      const propio = String(turno.usuarioId) === String(req.user.id);
      const permitido =
        esAdmin ||
        propio ||
        (await tienePermiso(conn, req.user.id, "CORRECCIONCAJA", "eliminar")) ||
        (await tienePermiso(conn, req.user.id, "REPORTES", "leer"));
      if (!permitido) {
        const e = new Error("Sólo podés imprimir el ticket de tus propios turnos");
        e.status = 403;
        throw e;
      }
      if (turno.abierto) {
        const e = new Error("El turno sigue abierto: todavía no tiene ticket de cierre");
        e.status = 409;
        throw e;
      }

      const registros = await registrosDelTurno(conn, turno);
      const [correcciones] = await conn.query(
        `SELECT * FROM correccioncaja WHERE AperturaId = ? ORDER BY CorreccionCajaId`,
        [aperturaId]
      );
      const posteriores = correcciones.filter((c) => c.CierreId != null).length;
      const cierreReg = registros.find(
        (r) => r.RegistroDiarioCajaId === turno.cierreId
      );
      const difAlCerrar = diferenciaAlCerrar({
        cierre: cierreReg,
        apertura: turno.apertura,
        registros,
        correcciones,
        turno,
      });
      return {
        turno: {
          aperturaId: turno.aperturaId,
          cierreId: turno.cierreId,
          cajaId: turno.cajaId,
          cajaDescripcion: turno.apertura.CajaDescripcion,
          usuarioId: turno.usuarioId,
          usuarioNombre: turno.apertura.UsuarioNombre || null,
          aperturaFecha: turno.apertura.RegistroDiarioCajaFecha,
          cierreFecha: turno.cierreFecha,
        },
        registros,
        correccionesPosteriores: posteriores,
        // Sobrante/faltante del ticket original (> 0 faltante): el guardado
        // al cerrar (migración 026) o, en cierres viejos, reconstruido.
        diferenciaAlCerrar: difAlCerrar,
        guardadoAlCerrar: cierreReg?.DiferenciaCierre != null,
        // La de hoy (con correcciones y el declarado corregido) y, si se
        // corrigió el declarado, antes/después/motivo.
        diferenciaActual: diferenciaActual({
          apertura: turno.apertura,
          cierre: cierreReg,
          registros,
        }),
        declaradoCorregido: correccionDelDeclarado(correcciones, turno.cierreId),
      };
    });
    if (!data) return res.status(404).json({ message: "Turno no encontrado" });
    res.json(data);
  } catch (error) {
    responderError(res, error, "Error obteniendo ticket de cierre:");
  }
};

// GET /correcciones/turno/:aperturaId
exports.getTurno = async (req, res) => {
  const aperturaId = Number(req.params.aperturaId);
  if (!Number.isInteger(aperturaId) || aperturaId <= 0) {
    return res.status(400).json({ message: "Turno inválido" });
  }
  try {
    const data = await conConexion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      const turno = await turnoDeApertura(conn, aperturaId);
      if (!turno) return null;
      if (!ctx.esSupervisor && String(turno.usuarioId) !== String(req.user.id)) {
        const e = new Error("Sólo podés ver tus propios turnos");
        e.status = 403;
        throw e;
      }

      const registros = await registrosDelTurno(conn, turno);

      const ventaIds = [...new Set(registros.map((r) => r.VentaId).filter((x) => x != null))];
      const pagoIds = [...new Set(registros.map((r) => r.PagoId).filter((x) => x != null))];

      let ventas = [];
      let items = [];
      if (ventaIds.length) {
        const ph = ventaIds.map(() => "?").join(", ");
        [ventas] = await conn.query(
          `SELECT v.VentaId, v.VentaFecha, v.VentaTipo, v.Total, v.VentaEntrega,
                  v.AlmacenId, c.ClienteNombre, c.ClienteApellido
           FROM venta v LEFT JOIN clientes c ON c.ClienteId = v.ClienteId
           WHERE v.VentaId IN (${ph})`,
          ventaIds
        );
        [items] = await conn.query(
          `SELECT vp.VentaId, vp.ProductoId, p.ProductoNombre,
                  vp.VentaProductoCantidad, vp.VentaProductoPrecioTotal
           FROM ventaproducto vp LEFT JOIN producto p ON p.ProductoId = vp.ProductoId
           WHERE vp.VentaId IN (${ph})
           ORDER BY vp.VentaId, vp.VentaProductoId`,
          ventaIds
        );
      }
      let pagos = [];
      if (pagoIds.length) {
        [pagos] = await conn.query(
          `SELECT p.PagoId, p.PagoTipo, p.PagoMonto, p.SuscripcionId, pl.PlanNombre,
                  c.ClienteNombre, c.ClienteApellido
           FROM pago p
           JOIN suscripcion s ON s.SuscripcionId = p.SuscripcionId
           LEFT JOIN clientes c ON c.ClienteId = s.ClienteId
           LEFT JOIN plan pl ON pl.PlanId = s.PlanId
           WHERE p.PagoId IN (${pagoIds.map(() => "?").join(", ")})`,
          pagoIds
        );
      }
      const [correcciones] = await conn.query(
        `SELECT k.*, u.UsuarioNombre
         FROM correccioncaja k
         LEFT JOIN usuario u ON u.UsuarioId = k.UsuarioId
         WHERE k.AperturaId = ?
         ORDER BY k.CorreccionCajaId DESC`,
        [aperturaId]
      );

      // Tipos de egreso para "Cargar egreso que faltó" (sin apertura/cierre).
      const [gruposEgreso] = await conn.query(
        `SELECT TipoGastoGrupoId, TipoGastoGrupoDescripcion FROM tipogastogrupo
         WHERE TipoGastoId = 1 AND TipoGastoGrupoId <> 2
         ORDER BY TipoGastoGrupoDescripcion`
      );

      const permiso = ctx.autorizar(turno);
      return {
        turno: {
          aperturaId: turno.aperturaId,
          cierreId: turno.cierreId,
          abierto: turno.abierto,
          cajaId: turno.cajaId,
          cajaDescripcion: turno.apertura.CajaDescripcion,
          localId: Number(turno.apertura.LocalId) || 0,
          usuarioId: turno.usuarioId,
          usuarioNombre: turno.apertura.UsuarioNombre || null,
          aperturaFecha: turno.apertura.RegistroDiarioCajaFecha,
          cierreFecha: turno.cierreFecha,
        },
        registros,
        ventas: ventas.map((v) => ({
          ...v,
          Items: items.filter((i) => i.VentaId === v.VentaId),
        })),
        pagos,
        correcciones,
        puedeCorregir: permiso.ok,
        motivoNoCorregible: permiso.ok ? null : permiso.message,
        esSupervisor: ctx.esSupervisor,
        medios: MEDIOS,
        gruposEgreso,
      };
    });
    if (!data) return res.status(404).json({ message: "Turno no encontrado" });
    res.json(data);
  } catch (error) {
    responderError(res, error, "Error obteniendo turno para corrección:");
  }
};

// POST /correcciones/movimiento/:id/medio  { medio, motivo }
exports.cambiarMedio = async (req, res) => {
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });
  const medio = String(req.body?.medio || "");
  if (!MEDIOS.includes(medio)) {
    return res.status(400).json({ message: `Medio inválido: ${medio || "(vacío)"}` });
  }
  try {
    const r = await enTransaccion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      return Correccion.cambiarMedioTx(conn, {
        registroId: Number(req.params.id),
        medio,
        motivo: v.motivo,
        usuarioId: req.user.id,
        autorizar: ctx.autorizar,
      });
    });
    res.json({ message: "Medio de cobro corregido", data: r });
  } catch (error) {
    responderError(res, error, "Error cambiando medio de cobro:");
  }
};

// POST /correcciones/venta/:id/anular  { motivo }
exports.anularVenta = async (req, res) => {
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });
  try {
    const r = await enTransaccion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      return Correccion.anularVentaTx(conn, {
        ventaId: Number(req.params.id),
        motivo: v.motivo,
        usuarioId: req.user.id,
        autorizar: ctx.autorizar,
      });
    });
    res.json({ message: "Venta anulada", data: r });
  } catch (error) {
    responderError(res, error, "Error anulando venta:");
  }
};

// POST /correcciones/pago/:id/anular  { motivo, eliminarSuscripcion? }
exports.anularCobro = async (req, res) => {
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });
  const opcion = req.body?.eliminarSuscripcion;
  if (opcion !== undefined && typeof opcion !== "boolean") {
    return res.status(400).json({ message: "eliminarSuscripcion tiene que ser true o false" });
  }
  const eliminarSuscripcion = opcion === true;
  try {
    const r = await enTransaccion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      return Correccion.anularCobroTx(conn, {
        pagoId: Number(req.params.id),
        motivo: v.motivo,
        usuarioId: req.user.id,
        autorizar: ctx.autorizar,
        eliminarSuscripcion,
      });
    });
    res.json({
      message: r.suscripcionEliminada ? "Cobro anulado y suscripción eliminada" : "Cobro anulado",
      data: { correccionId: r.correccionId, suscripcionEliminada: r.suscripcionEliminada },
    });
  } catch (error) {
    responderError(res, error, "Error anulando cobro:");
  }
};

/**
 * Borra un movimiento suelto (egreso, ingreso manual o "Anul. pago" viejo) de
 * un turno cerrado. Los cobros, ventas, aperturas y cierres se rechazan en
 * validarCambioRegistro: tienen su propia corrección.
 */
exports.eliminarMovimiento = async (req, res) => {
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });
  try {
    const r = await enTransaccion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      return Correccion.eliminarRegistroTx(conn, {
        registroId: Number(req.params.id),
        motivo: v.motivo,
        usuarioId: req.user.id,
        autorizar: ctx.autorizar,
        soloTurnoCerrado: true,
      });
    });
    res.json({ message: "Movimiento eliminado", data: { correccionId: r.correccionId } });
  } catch (error) {
    responderError(res, error, "Error eliminando movimiento:");
  }
};

/**
 * Valida el cuerpo de "cargar venta faltante". Exportado para tests.
 * Exige que lo cobrado sume exactamente el total de los productos: es una
 * carga hecha a posteriori por un supervisor y no hay POS que lo controle.
 */
function validarVentaFaltante(body = {}) {
  const Productos = Array.isArray(body.Productos) ? body.Productos : [];
  if (!Productos.length) return { error: "Agregá al menos un producto" };
  let totalProductos = 0;
  const limpios = [];
  for (const p of Productos) {
    const cantidad = Number(p.VentaProductoCantidad);
    const precioTotal = Math.round(Number(p.VentaProductoPrecioTotal));
    if (!Number(p.ProductoId) || !(cantidad > 0) || !(precioTotal >= 0)) {
      return { error: "Cada producto necesita producto, cantidad y precio" };
    }
    totalProductos += precioTotal;
    limpios.push({
      ProductoId: Number(p.ProductoId),
      VentaProductoCantidad: cantidad,
      VentaProductoPrecioTotal: precioTotal,
      ProductoUnidad: p.ProductoUnidad === "C" ? "C" : "U",
    });
  }
  const pagos = body.Pagos || {};
  const efectivo = Math.round(Number(pagos.Efectivo) || 0);
  const banco = Math.round(Number(pagos.Banco) || 0);
  const voucher = Math.round(Number(pagos.Voucher) || 0);
  const transferencia = Math.round(Number(pagos.Transferencia) || 0);
  const cuentaCliente = Math.round(Number(pagos.CuentaCliente) || 0);
  if ([efectivo, banco, voucher, transferencia, cuentaCliente].some((x) => x < 0)) {
    return { error: "Los montos no pueden ser negativos" };
  }
  const cobrado = efectivo + banco + voucher + transferencia + cuentaCliente;
  if (cobrado !== totalProductos) {
    return {
      error: `Lo cobrado (${cobrado}) no coincide con el total de los productos (${totalProductos})`,
    };
  }
  if (cuentaCliente > 0 && (!Number(body.ClienteId) || Number(body.ClienteId) === 1)) {
    return { error: "Una venta a cuenta necesita un cliente identificado" };
  }
  return {
    venta: {
      Productos: limpios,
      efectivo,
      banco,
      voucher,
      transferencia,
      cuentaCliente,
      ClienteId: Number(body.ClienteId) || 1,
      AlmacenOrigenId: Number(body.AlmacenOrigenId) || null,
    },
  };
}
exports.validarVentaFaltante = validarVentaFaltante;

// POST /correcciones/turno/:aperturaId/venta  { motivo, Productos, Pagos, ClienteId?, AlmacenOrigenId? }
exports.cargarVenta = async (req, res) => {
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });
  const vf = validarVentaFaltante(req.body);
  if (vf.error) return res.status(400).json({ message: vf.error });
  try {
    const r = await enTransaccion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      return Correccion.cargarVentaEnTurnoTx(conn, {
        aperturaId: Number(req.params.aperturaId),
        motivo: v.motivo,
        usuarioId: req.user.id,
        autorizar: ctx.autorizar,
        venta: vf.venta,
      });
    });
    res.status(201).json({ message: "Venta cargada en el turno", data: r });
  } catch (error) {
    responderError(res, error, "Error cargando venta faltante:");
  }
};

// POST /correcciones/turno/:aperturaId/egreso
//   { motivo, TipoGastoGrupoId, RegistroDiarioCajaMonto, RegistroDiarioCajaDetalle? }
// Egreso que se pagó con plata del cajón pero nunca se registró: se carga en
// su turno cerrado para que ese cierre quede cuadrado.
exports.cargarEgreso = async (req, res) => {
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });
  const ve = validarEgresoFaltante(req.body);
  if (ve.error) return res.status(400).json({ message: ve.error });
  try {
    const r = await enTransaccion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      return Correccion.cargarEgresoEnTurnoTx(conn, {
        aperturaId: Number(req.params.aperturaId),
        motivo: v.motivo,
        usuarioId: req.user.id,
        autorizar: ctx.autorizar,
        egreso: ve.egreso,
      });
    });
    res.status(201).json({ message: "Egreso cargado en el turno", data: r });
  } catch (error) {
    responderError(res, error, "Error cargando egreso faltante:");
  }
};

// POST /correcciones/turno/:aperturaId/declarado  { monto, motivo }
// Corrige el monto que el cajero declaró al cerrar (ej. puso 71.200 y eran
// 60.000). Mismas reglas que cualquier corrección de un turno cerrado:
// supervisor, dentro del plazo, con motivo, y queda en correccioncaja. La
// diferencia guardada al cerrar (DiferenciaCierre) no se toca: el ticket y
// Control de caja muestran la de esa noche y la corregida.
exports.corregirDeclarado = async (req, res) => {
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });
  // Sólo número o texto numérico: Number(true) es 1 y Number([5]) es 5.
  const crudo = req.body?.monto;
  const monto = Number(crudo);
  const esNumerico =
    typeof crudo === "number" || (typeof crudo === "string" && crudo.trim() !== "");
  if (!esNumerico || !Number.isFinite(monto) || monto < 0 || Math.round(monto) !== monto) {
    return res.status(400).json({ message: "El monto declarado tiene que ser un número entero, cero o mayor" });
  }
  const aperturaId = Number(req.params.aperturaId);
  if (!Number.isInteger(aperturaId) || aperturaId <= 0) {
    return res.status(400).json({ message: "Turno inválido" });
  }
  try {
    const r = await enTransaccion(async (conn) => {
      const turno = await turnoDeApertura(conn, aperturaId);
      if (!turno) {
        const e = new Error("Turno no encontrado");
        e.status = 404;
        throw e;
      }
      if (turno.abierto) {
        const e = new Error("El turno sigue abierto: el monto se declara al cerrar la caja");
        e.status = 409;
        throw e;
      }
      const ctx = await contexto(conn, req.user);
      const hecho = await Correccion.editarRegistroTx(conn, {
        registroId: turno.cierreId,
        body: { RegistroDiarioCajaMonto: monto },
        motivo: v.motivo,
        usuarioId: req.user.id,
        autorizar: ctx.autorizar,
      });
      if (hecho.correccionId == null) {
        const miles = String(monto).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
        const e = new Error(`El monto declarado ya es Gs. ${miles}: no hay nada que corregir`);
        e.status = 409;
        throw e;
      }
      return hecho;
    });
    res.json({ message: "Monto declarado corregido", data: r });
  } catch (error) {
    responderError(res, error, "Error corrigiendo el monto declarado:");
  }
};

// POST /correcciones/turno-pasado
// { CajaId, fecha, horaApertura, horaCierre, montoApertura, montoCierre, motivo }
// Crea un turno ya cerrado para un día en que no se abrió la caja; después se
// le cargan ventas y egresos con "Cargar venta/egreso que faltó". Sólo el
// supervisor, dentro del plazo de corrección. El turno queda a nombre de
// quien lo carga. Ver models/correccionCaja.model.js, crearTurnoPasadoTx.
exports.crearTurnoPasado = async (req, res) => {
  const v = validarMotivo(req.body?.motivo);
  if (v.error) return res.status(400).json({ message: v.error });
  try {
    const r = await enTransaccion(async (conn) => {
      const ctx = await contexto(conn, req.user);
      if (!ctx.esSupervisor) {
        const e = new Error("Sólo un supervisor puede cargar un día en que no se abrió la caja");
        e.status = 403;
        throw e;
      }
      const vt = validarTurnoPasado(req.body, {
        hoyISO: ctx.hoyISO,
        ahora: new Date(),
        plazoDias: ctx.plazoDias,
      });
      if (vt.error) {
        const e = new Error(vt.error);
        e.status = 400;
        throw e;
      }
      return Correccion.crearTurnoPasadoTx(conn, {
        usuarioId: req.user.id,
        turno: vt.turno,
        motivo: v.motivo,
      });
    });
    res.status(201).json({ message: "Turno creado", data: r });
  } catch (error) {
    responderError(res, error, "Error creando turno de un día anterior:");
  }
};
