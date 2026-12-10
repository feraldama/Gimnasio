// Reporte de gerencia "Control de caja por usuario": por cajero, lo que cobró
// (por medio), los gastos que cargó, sus turnos con faltante o sobrante, las
// anulaciones que hizo y las correcciones de caja. Es un control contra
// errores y fraude que hoy está repartido en varias pantallas.
//
// DE DÓNDE SALE CADA COSA (ver el detalle en reportes.controller)
//   COBROS        Movimientos de ingreso de `registrodiariocaja` (TipoGastoId
//                 2, grupo distinto de 2 = apertura), por UsuarioId. Es la
//                 única fuente que cubre gimnasio, cantina, cancha y cobros de
//                 crédito con el usuario que cobró. Cancha (grupo 7) guarda
//                 todos los medios en el mismo grupo, por eso va aparte.
//   GASTOS        Egresos (TipoGastoId 1, grupo distinto de 2 = cierre) que
//                 NO son anulaciones.
//   ANULACIONES   Quién anuló:
//                   - correccioncaja con acción ANULAR (ventas y pagos), y
//                   - egresos que revierten un cobro: grupo 10 (ANULACION
//                     COBRO CANCHA) o marcados con AnulaPagoId (pagos viejos
//                     sin vínculo a caja). Esos no dejan correccioncaja.
//   CANCELACIONES Suscripciones y reservas canceladas o eliminadas a mano,
//                 por quien lo hizo (tabla cambioestado, migración 030; ver
//                 utils/cambioEstado.js). Van aparte de las anulaciones: no
//                 mueven caja. Las reactivaciones van sólo al detalle. Lo
//                 anterior a la migración 030 no guardaba el usuario.
//   TURNOS        Cierres del período con su diferencia al cerrar (> 0
//                 faltante, < 0 sobrante): la guardada al cerrar (migración
//                 026) o la reconstruida igual que el ticket de cierre
//                 (diferenciaAlCerrar).
//   CORRECCIONES  correccioncaja salvo ANULAR, por quien la hizo. Además, por
//                 dueño del turno, las que hizo OTRA persona sobre sus turnos.

const {
  clasificarCambio,
  descripcionCambio,
  detalleCambio,
  montoCambio,
} = require("./cambioEstado");

const MEDIOS = {
  1: "efectivo",
  3: "credito",
  4: "pos",
  5: "voucher",
  6: "transferencia",
  7: "cancha",
};
const GRUPO_ANULACION_CANCHA = 10;
// El egreso con que pago.controller anula un pago sin vínculo a caja usa el
// grupo del MEDIO del pago, que del lado de los egresos es otra categoría
// (6 = TALLER, ...). Se reconoce por AnulaPagoId (migración 029), no por el
// detalle, que se puede editar. El Tablero usa la misma marca.

/** Grupo de un ingreso de caja → medio de cobro del reporte. */
function medioDeCobro(grupo) {
  return MEDIOS[Number(grupo)] || "otros";
}

/** ¿El egreso revierte un cobro (anulación) en vez de ser un gasto? */
function esEgresoDeAnulacion(r) {
  if (Number(r.TipoGastoGrupoId) === GRUPO_ANULACION_CANCHA) return true;
  return r.AnulaPagoId != null;
}

function json(v) {
  if (v == null) return null;
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

const numero = (v) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));

/**
 * Monto de una corrección de caja, leído de su JSON (la tabla no tiene
 * columna de monto). null si la acción no tiene un monto claro.
 */
function montoCorreccion(c) {
  const antes = json(c.CorreccionCajaAntes) || {};
  const despues = json(c.CorreccionCajaDespues) || {};
  switch (c.CorreccionCajaAccion) {
    case "ANULAR": {
      const ingresos = (antes.movimientos || []).filter(
        (m) => Number(m.TipoGastoId) === 2 && Number(m.TipoGastoGrupoId) !== 2
      );
      if (ingresos.length) {
        return ingresos.reduce((s, m) => s + (Number(m.RegistroDiarioCajaMonto) || 0), 0);
      }
      return numero(antes.venta?.Total) ?? numero(antes.pago?.PagoMonto);
    }
    case "CARGAR":
      return numero(despues.Total) ?? numero(despues.RegistroDiarioCajaMonto);
    default:
      return numero(antes.RegistroDiarioCajaMonto) ?? numero(antes.PagoMonto);
  }
}

const ENTIDAD = { VENTA: "venta", PAGO: "pago", REGISTRO: "movimiento" };

function descripcionCorreccion(c) {
  const ent = `${ENTIDAD[c.CorreccionCajaEntidad] || String(c.CorreccionCajaEntidad).toLowerCase()} #${c.CorreccionCajaEntidadId}`;
  switch (c.CorreccionCajaAccion) {
    case "ANULAR":
      return `Anulación ${ent}`;
    case "CARGAR":
      return `Carga de ${ent}`;
    case "METODO":
      return `Cambio de medio de ${ent}`;
    case "EDITAR":
      return `Edición de ${ent}`;
    case "ELIMINAR":
      return `Eliminación de ${ent}`;
    case "CREAR":
      return c.CorreccionCajaEntidad === "TURNO"
        ? "Turno cargado de un día sin caja"
        : `Creación de ${ent}`;
    default:
      return `${c.CorreccionCajaAccion} ${ent}`;
  }
}

function descripcionEgresoAnulacion(e) {
  if (Number(e.TipoGastoGrupoId) === GRUPO_ANULACION_CANCHA) return "Anulación cobro cancha";
  return e.AnulaPagoId != null ? `Anulación pago #${e.AnulaPagoId}` : "Anulación";
}

const vacio = (usuarioId, nombre) => ({
  usuarioId,
  nombre,
  cobros: {
    efectivo: 0, credito: 0, pos: 0, voucher: 0,
    transferencia: 0, cancha: 0, otros: 0, total: 0, cantidad: 0,
  },
  gastos: { cantidad: 0, monto: 0 },
  turnos: { cantidad: 0, conDiferencia: 0, faltantes: 0, sobrantes: 0 },
  anulaciones: { cantidad: 0, monto: 0 },
  cancelaciones: { cantidad: 0, monto: 0 },
  correccionesHechas: 0,
  correccionesDeOtros: 0,
});

/**
 * @param {{
 *   usuarios: Array<{usuarioId:string, nombre:string}>,
 *   cobros: Array<{usuarioId:string, grupo:number, cantidad:number, monto:number}>,
 *   egresos: Array<{id:number, usuarioId:string, fecha:string, TipoGastoGrupoId:number, Detalle:string, monto:number}>,
 *   turnos: Array<{usuarioId:string, aperturaId:number, cierreId:number, cierreFecha:string, caja:string, declarado:number, diferencia:number, correccionesPosteriores:number}>,
 *   correcciones: Array<object>,  // filas de correccioncaja + id, fecha, usuarioId, duenoTurno
 *   cambiosEstado?: Array<{usuarioId:string|null, fecha:string, entidad:string, entidadId:number, antes:string|null, despues:string, datos:object|null}>,
 * }} datos
 */
function armarControlCaja({ usuarios, cobros, egresos, turnos, correcciones, cambiosEstado }) {
  const nombres = new Map((usuarios || []).map((u) => [String(u.usuarioId), u.nombre]));
  const nombreDe = (id) => (id == null ? null : nombres.get(String(id)) || String(id));
  const filas = new Map();
  const de = (id) => {
    const k = String(id);
    if (!filas.has(k)) filas.set(k, vacio(k, nombreDe(k)));
    return filas.get(k);
  };

  for (const c of cobros || []) {
    const f = de(c.usuarioId);
    const monto = Number(c.monto) || 0;
    f.cobros[medioDeCobro(c.grupo)] += monto;
    f.cobros.total += monto;
    f.cobros.cantidad += Number(c.cantidad) || 0;
  }

  const detalle = [];
  for (const e of egresos || []) {
    const f = de(e.usuarioId);
    const monto = Number(e.monto) || 0;
    if (esEgresoDeAnulacion(e)) {
      f.anulaciones.cantidad += 1;
      f.anulaciones.monto += monto;
      detalle.push({
        fecha: e.fecha,
        tipo: descripcionEgresoAnulacion(e),
        hechoPor: String(e.usuarioId),
        hechoPorNombre: nombreDe(e.usuarioId),
        turnoDe: null,
        turnoDeNombre: null,
        motivo: e.Detalle || "",
        monto,
      });
    } else {
      f.gastos.cantidad += 1;
      f.gastos.monto += monto;
    }
  }

  for (const t of turnos || []) {
    const f = de(t.usuarioId);
    const d = Number(t.diferencia) || 0;
    f.turnos.cantidad += 1;
    if (d !== 0) f.turnos.conDiferencia += 1;
    if (d > 0) f.turnos.faltantes += d;
    if (d < 0) f.turnos.sobrantes += -d;
  }

  for (const c of correcciones || []) {
    const hizo = de(c.usuarioId);
    const monto = montoCorreccion(c);
    if (c.CorreccionCajaAccion === "ANULAR") {
      hizo.anulaciones.cantidad += 1;
      hizo.anulaciones.monto += monto || 0;
    } else {
      hizo.correccionesHechas += 1;
    }
    if (c.duenoTurno != null && String(c.duenoTurno) !== String(c.usuarioId)) {
      de(c.duenoTurno).correccionesDeOtros += 1;
    }
    detalle.push({
      fecha: c.fecha,
      tipo: descripcionCorreccion(c),
      hechoPor: String(c.usuarioId),
      hechoPorNombre: nombreDe(c.usuarioId),
      turnoDe: c.duenoTurno == null ? null : String(c.duenoTurno),
      turnoDeNombre: nombreDe(c.duenoTurno),
      motivo: c.CorreccionCajaMotivo || "",
      monto,
    });
  }

  for (const c of cambiosEstado || []) {
    const tipo = clasificarCambio(c);
    if (!tipo) continue;
    const monto = montoCambio(c);
    if (c.usuarioId != null) {
      // Quien sólo reactiva también aparece en la tabla por usuario.
      const f = de(c.usuarioId);
      if (tipo !== "REACTIVACION") {
        f.cancelaciones.cantidad += 1;
        f.cancelaciones.monto += monto || 0;
      }
    }
    detalle.push({
      fecha: c.fecha,
      tipo: descripcionCambio(c),
      hechoPor: c.usuarioId == null ? null : String(c.usuarioId),
      hechoPorNombre: c.usuarioId == null ? "(sin usuario)" : nombreDe(c.usuarioId),
      turnoDe: null,
      turnoDeNombre: null,
      motivo: detalleCambio(c),
      monto,
    });
  }

  const lista = [...filas.values()].sort(
    (a, b) => b.cobros.total - a.cobros.total || a.nombre.localeCompare(b.nombre)
  );

  const turnosConDiferencia = (turnos || [])
    .filter((t) => Number(t.diferencia) !== 0)
    .map((t) => ({ ...t, diferencia: Number(t.diferencia), usuarioNombre: nombreDe(t.usuarioId) }))
    .sort((a, b) => b.diferencia - a.diferencia);

  detalle.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));

  const suma = (fn) => lista.reduce((s, u) => s + fn(u), 0);
  return {
    usuarios: lista,
    turnosConDiferencia,
    detalle,
    totales: {
      cobrado: suma((u) => u.cobros.total),
      gastos: suma((u) => u.gastos.monto),
      faltantes: suma((u) => u.turnos.faltantes),
      sobrantes: suma((u) => u.turnos.sobrantes),
      anulaciones: suma((u) => u.anulaciones.cantidad),
      cancelaciones: suma((u) => u.cancelaciones.cantidad),
      correcciones: suma((u) => u.correccionesHechas),
      turnos: suma((u) => u.turnos.cantidad),
    },
  };
}

module.exports = {
  medioDeCobro,
  esEgresoDeAnulacion,
  descripcionEgresoAnulacion,
  montoCorreccion,
  armarControlCaja,
};
