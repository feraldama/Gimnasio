import api from "./api";
import type { AxiosError } from "axios";
import type { RegistroDiarioCajaRow } from "./registros.service";

export interface ReporteGimnasioRow {
  semana: string;
  inscriptos: number;
  acumulado: number;
  capacidad: number;
  ocupacionPct: number;
}

export interface ReporteGimnasioResponse {
  anio: number;
  mes: number;
  capacidad: number;
  data: ReporteGimnasioRow[];
  totalInscriptos: number;
  ocupacionFinalPct: number;
}

export interface ReporteCanchaRow {
  dia: number;
  etiqueta: string;
  ingreso: number;
  reservas: number;
  meta: number;
  cumplimientoPct: number;
}

export interface ReporteCanchaResponse {
  anio: number;
  mes: number;
  meta: number;
  data: ReporteCanchaRow[];
  totalIngreso: number;
  diasConIngreso: number;
  promedioDiario: number;
}

export interface ReporteCantinaRow {
  dia: number;
  etiqueta: string;
  recaudado: number;
  cantidadVentas: number;
  efectivo: number;
  valorStock: number;
  rotacionPct: number;
}

export interface ReporteCantinaResponse {
  anio: number;
  mes: number;
  valorStockActual: number;
  data: ReporteCantinaRow[];
  totalRecaudado: number;
}

async function fetchReporte<T>(
  path: string,
  anio: number,
  mes: number,
  extraParams: Record<string, string | number | undefined> = {}
): Promise<T> {
  try {
    const r = await api.get(path, { params: { anio, mes, ...extraParams } });
    return r.data as T;
  } catch (e) {
    const ax = e as AxiosError<{ error?: string; message?: string }>;
    throw (
      ax.response?.data || { message: `Error en reporte ${path}` }
    );
  }
}

export const getReporteGimnasioOcupacion = (anio: number, mes: number) =>
  fetchReporte<ReporteGimnasioResponse>("/reportes/gimnasio/ocupacion", anio, mes);

// ---------- Meta de socios del mes ----------
// Personas distintas que pagaron en el mes (nuevos + renovaciones), cada una
// en la semana de su primer pago, contra META_SOCIOS_MENSUAL.
export interface ReporteMetaSociosRow {
  semana: string;
  personas: number;
  acumulado: number;
  metaPct: number | null;
  acumuladoMesAnterior: number;
}

export type EstadoMetaSocios =
  | "cumplida"
  | "en_curso"
  | "no_cumplida"
  | "sin_meta";

export interface ReporteMetaSociosResponse {
  anio: number;
  mes: number;
  meta: number;
  data: ReporteMetaSociosRow[];
  totalPersonas: number;
  metaPct: number | null;
  faltan: number | null;
  estado: EstadoMetaSocios;
  /** Hoy cae dentro del mes pedido. */
  enCurso: boolean;
  /** Hasta qué día del mes hay datos; null en un mes futuro. */
  diaCorte: number | null;
  mesAnterior: {
    anio: number;
    mes: number;
    total: number;
    /** Lo que llevaba el mes anterior al mismo día de corte (mes en curso)
     *  o su total (mes cerrado); null en un mes futuro. */
    alMismoDia: number | null;
  };
  /** Mes en curso sin llegar a la meta; si no, null. */
  ritmo: {
    diasRestantes: number;
    porDia: number;
    porSemana: number | null;
  } | null;
  /** Mes en curso desde el día 8; si no, null. */
  proyeccion: { proyectado: number; llega: boolean } | null;
}

export const getReporteGimnasioMetaSocios = (anio: number, mes: number) =>
  fetchReporte<ReporteMetaSociosResponse>(
    "/reportes/gimnasio/meta-socios",
    anio,
    mes
  );

export const getReporteCanchaDiario = (anio: number, mes: number) =>
  fetchReporte<ReporteCanchaResponse>("/reportes/cancha/diario", anio, mes);

// ---------- Desglose mensual de Cancha ----------
export interface ReporteCanchaDesglosePorCancha {
  canchaId: number;
  canchaNombre: string;
  ingreso: number;
  reservas: number;
  horasOcupadas: number;
  horasDisponibles: number;
  ocupacionPct: number;
}

export interface ReporteCanchaDesglosePorBanda {
  bandaId: number | null;
  nombre: string;
  ingreso: number;
  reservas: number;
}

export interface ReporteCanchaDesgloseResponse {
  anio: number;
  mes: number;
  horario: { inicio: number; fin: number; horasPorDia: number };
  totales: {
    ingreso: number;
    reservas: number;
    horasOcupadas: number;
    horasDisponibles: number;
    ocupacionPct: number;
  };
  porCancha: ReporteCanchaDesglosePorCancha[];
  porBanda: ReporteCanchaDesglosePorBanda[];
}

export const getReporteCanchaDesglose = (
  anio: number,
  mes: number,
  canchaId?: number | null
) =>
  fetchReporte<ReporteCanchaDesgloseResponse>(
    "/reportes/cancha/desglose",
    anio,
    mes,
    canchaId ? { canchaId } : {}
  );

// ---------- Heatmap día-semana × hora ----------
export interface HeatmapCelda {
  dia: number; // 0=Lun..6=Dom
  hora: number;
  reservas: number;
  ingreso: number;
}

export interface ReporteHeatmapResponse {
  anio: number;
  mes: number;
  horario: { inicio: number; fin: number; horasPorDia: number };
  horas: number[];
  matriz: HeatmapCelda[];
  top: HeatmapCelda[];
  porDia: { dia: number; reservas: number; ingreso: number }[];
  totales: { reservas: number; ingreso: number };
}

export const getReporteCanchaHeatmap = (
  anio: number,
  mes: number,
  canchaId?: number | null
) =>
  fetchReporte<ReporteHeatmapResponse>(
    "/reportes/cancha/heatmap",
    anio,
    mes,
    canchaId ? { canchaId } : {}
  );

export const getReporteCantinaDiario = (anio: number, mes: number) =>
  fetchReporte<ReporteCantinaResponse>("/reportes/cantina/diario", anio, mes);

// ---------- Suscripciones vigentes por rango de fechas ----------
// Ojo con la diferencia respecto de `getReporteGimnasioOcupacion`: aquel
// cuenta INSCRIPCIONES del mes (agrupa por fecha de inicio), éste cuenta
// cuántas suscripciones están VIGENTES, que incluye las que arrancaron antes
// del rango y siguen corriendo.

/** Un punto de la serie: es un stock (foto del día), no un acumulado. */
export interface SuscripcionesVigentesPunto {
  fecha: string;
  suscripciones: number;
  socios: number;
}

export interface SuscripcionVigenteDetalle {
  suscripcionId: number;
  clienteId: number;
  socio: string;
  ruc: string;
  telefono: string;
  planId: number;
  plan: string;
  planPrecio: number;
  modalidad: string;
  clasesRestantes: number;
  /** Vigencia real de la suscripción, sin recortar. */
  fechaInicio: string;
  fechaFin: string;
  /**
   * Tramo efectivamente cubierto DENTRO del rango consultado. Difiere de
   * fechaInicio/fechaFin justo cuando la suscripción cruza un extremo: una
   * del 5/5 al 5/6, consultada sobre junio entero, cubre 01/06 → 05/06.
   */
  cubreDesde: string;
  cubreHasta: string;
  /** Días de esta suscripción que caen dentro del rango consultado. */
  diasEnRango: number;
  diasTotales: number;
  /** Vigencia a HOY: A activa, V vencida, F futura, C cancelada, S suspendida. */
  estado: string;
  estadoPago: "PAGADA" | "PENDIENTE";
  totalPagado: number;
  saldoPendiente: number;
}

export interface SuscripcionesVigentesPorPlan {
  planId: number;
  plan: string;
  planPrecio: number;
  suscripciones: number;
  socios: number;
}

export interface SuscripcionesVigentesResumen {
  suscripciones: number;
  socios: number;
  altas: number;
  bajas: number;
  completas: number;
  vigentesAlInicio: number;
  sociosAlInicio: number;
  vigentesAlFin: number;
  sociosAlFin: number;
}

export interface ReporteSuscripcionesVigentesResponse {
  fechaDesde: string;
  fechaHasta: string;
  dias: number;
  /** Grano de la serie, elegido por el backend según el largo del rango. */
  paso: "dia" | "semana" | "mes";
  planId: number | null;
  incluirCanceladas: boolean;
  resumen: SuscripcionesVigentesResumen & {
    /**
     * Promedio de los PUNTOS de la serie, no necesariamente de los días: la
     * serie es diaria sólo si `paso === "dia"`. Mismo criterio para `pico`,
     * que es el mejor punto muestreado.
     */
    promedioSerie: number;
    pico: SuscripcionesVigentesPunto | null;
  };
  /**
   * Totales del período contiguo anterior, del mismo largo. `null` cuando no
   * se pidió comparar — distinto de "el período anterior estuvo vacío".
   */
  comparacion: {
    desde: string;
    hasta: string;
    resumen: SuscripcionesVigentesResumen;
  } | null;
  serie: SuscripcionesVigentesPunto[];
  porPlan: SuscripcionesVigentesPorPlan[];
  detalle: SuscripcionVigenteDetalle[];
  detalleTruncado: boolean;
  limiteDetalle: number;
}

export interface SuscripcionesVigentesOpts {
  planId?: number | null;
  incluirCanceladas?: boolean;
  limite?: number;
  comparar?: boolean;
}

export const getReporteSuscripcionesVigentes = async (
  fechaDesde: string,
  fechaHasta: string,
  opts: SuscripcionesVigentesOpts = {}
): Promise<ReporteSuscripcionesVigentesResponse> => {
  try {
    const r = await api.get("/reportes/gimnasio/suscripciones-vigentes", {
      params: {
        fechaDesde,
        fechaHasta,
        ...(opts.planId ? { planId: opts.planId } : {}),
        ...(opts.incluirCanceladas ? { incluirCanceladas: 1 } : {}),
        ...(opts.limite ? { limite: opts.limite } : {}),
        ...(opts.comparar ? { comparar: 1 } : {}),
      },
    });
    return r.data as ReporteSuscripcionesVigentesResponse;
  } catch (e) {
    const ax = e as AxiosError<{ error?: string; message?: string }>;
    throw (
      ax.response?.data || {
        message: "Error al obtener el reporte de suscripciones vigentes",
      }
    );
  }
};

export interface DashboardGimnasioKpis {
  sociosActivos: number;
  proximosAVencer7d: number;
  cobradoHoy: number;
  cobrosHoy: number;
  asistenciasHoy: number;
}

export const getDashboardGimnasioKpis = async (): Promise<DashboardGimnasioKpis> => {
  try {
    const r = await api.get("/reportes/dashboard/gimnasio-kpis");
    return r.data;
  } catch (e) {
    const ax = e as AxiosError<{ message?: string }>;
    throw ax.response?.data || { message: "Error al obtener KPIs" };
  }
};

// ===== Resumen por local (Gimnasio / Salón / total general) =====
// `local_id` 0 = sin local (venta de un admin, caja administrativa).

export interface ResumenLocalMontoRow {
  local_id: number;
  tipo: string;
  cantidad: number;
  total: number;
}

export interface ResumenLocalVentaSinCaja {
  VentaId: number;
  VentaFecha: string;
  local_id: number;
  VentaTipo: string;
  Total: number;
  VentaEntrega: number;
  VentaUsuario: string;
}

export interface ResumenLocalResponse {
  fechaDesde: string;
  fechaHasta: string;
  /** Hora de corte del día de trabajo (api/utils/diaOperativo.js). */
  horaCorte?: number;
  locales: { LocalId: number; LocalNombre: string }[];
  ventas: ResumenLocalMontoRow[];
  suscripciones: ResumenLocalMontoRow[];
  ventasSinCaja: ResumenLocalVentaSinCaja[];
  creditos: { local_id: number; cantidad: number; saldo: number }[];
  stock: { local_id: number; valor: number }[];
  /** Movimientos de caja con un día de margen a cada lado, con caja.LocalId. */
  caja: RegistroDiarioCajaRow[];
}

export const getResumenLocal = async (
  fechaDesde: string,
  fechaHasta: string
): Promise<ResumenLocalResponse> => {
  try {
    const r = await api.get("/reportes/resumen-local", {
      params: { fechaDesde, fechaHasta },
    });
    return r.data as ResumenLocalResponse;
  } catch (e) {
    const ax = e as AxiosError<{ error?: string; message?: string }>;
    const data = ax.response?.data;
    throw {
      message:
        data?.error || data?.message || "Error al obtener el resumen por local",
    };
  }
};

// ---------- Reportes de gerencia (sección Gimnasio de Reportes) ----------
async function getGerencia<T>(
  path: string,
  params: Record<string, string | number>,
  mensaje: string
): Promise<T> {
  try {
    const r = await api.get(path, { params });
    return r.data as T;
  } catch (e) {
    const ax = e as AxiosError<{ error?: string; message?: string }>;
    const data = ax.response?.data;
    throw { message: data?.error || data?.message || mensaje };
  }
}

// Socios cuya última cobertura venció hace entre diasDesde y diasHasta días
// y no renovaron. Definiciones en api/utils/sociosRecuperar.js.
export interface SocioRecuperarRow {
  clienteId: number;
  nombre: string;
  apellido: string;
  telefono: string;
  /** Celular en formato internacional para wa.me; null si no es celular. */
  whatsapp: string | null;
  planNombre: string;
  fechaVencimiento: string;
  diasSinPlan: number;
  suscripciones: number;
  totalPagado: number;
  /** Último contacto por WhatsApp desde la lista, posterior al vencimiento. */
  contacto: ContactoSocio | null;
}

export interface ContactoSocio {
  /** YYYY-MM-DD HH:mm */
  fecha: string;
  usuario: string;
  usuarioNombre: string;
  veces: number;
}

export interface SociosRecuperarResponse {
  fecha: string;
  diasDesde: number;
  diasHasta: number;
  data: SocioRecuperarRow[];
  resumen: {
    total: number;
    conTelefono: number;
    conWhatsapp: number;
    conContacto: number;
    porPlan: { planNombre: string; cantidad: number }[];
  };
  /** De los contactados en los últimos `dias` días, cuántos volvieron a pagar. */
  seguimiento: {
    dias: number;
    contactados: number;
    volvieron: number;
    porcentaje: number | null;
  };
}

export const getSociosRecuperar = (diasDesde: number, diasHasta: number) =>
  getGerencia<SociosRecuperarResponse>(
    "/reportes/gimnasio/socios-recuperar",
    { diasDesde, diasHasta },
    "Error al obtener socios para recuperar"
  );

/**
 * Registra que el usuario le escribió por WhatsApp a un socio de la lista.
 * null: quedó guardado pero ya no cuenta para la lista (renovó mientras tanto).
 */
export async function registrarContactoSocio(
  clienteId: number,
): Promise<ContactoSocio | null> {
  try {
    const r = await api.post(
      `/reportes/gimnasio/socios-recuperar/${clienteId}/contacto`,
    );
    return (r.data as { contacto: ContactoSocio | null }).contacto;
  } catch (e) {
    const ax = e as AxiosError<{ error?: string; message?: string }>;
    const data = ax.response?.data;
    throw { message: data?.error || data?.message || "No se pudo registrar el contacto" };
  }
}

// Ingreso cobrado por plan en un período. El total cierra contra la línea
// Gimnasio del Tablero mensual. Definiciones en api/utils/ingresosPorPlan.js.
export interface IngresoPorPlanRow {
  planId: number;
  planNombre: string;
  planPrecio: number;
  planActivo: boolean;
  suscripciones: number;
  personas: number;
  ingreso: number;
  vigentes: number;
  participacionPct: number;
  promedioPorPersona: number | null;
}

export interface IngresosPorPlanResponse {
  fechaDesde: string;
  fechaHasta: string;
  planes: IngresoPorPlanRow[];
  planesSinVentas: string[];
  totales: {
    ingreso: number;
    suscripciones: number;
    vigentes: number;
    personas: number;
    promedioPorPersona: number | null;
  };
}

export const getIngresosPorPlan = (fechaDesde: string, fechaHasta: string) =>
  getGerencia<IngresosPorPlanResponse>(
    "/reportes/gimnasio/ingresos-por-plan",
    { fechaDesde, fechaHasta },
    "Error al obtener ingresos por plan"
  );

// ---------- Control de caja por usuario (sección Caja de Reportes) ----------
// Definiciones y fuentes en api/utils/controlCaja.js.
export interface ControlCajaUsuario {
  usuarioId: string;
  nombre: string;
  cobros: {
    efectivo: number;
    credito: number;
    pos: number;
    voucher: number;
    transferencia: number;
    cancha: number;
    otros: number;
    total: number;
    cantidad: number;
  };
  gastos: { cantidad: number; monto: number };
  /** faltantes y sobrantes en positivo; diferencia > 0 = faltante. */
  turnos: { cantidad: number; conDiferencia: number; faltantes: number; sobrantes: number };
  anulaciones: { cantidad: number; monto: number };
  /** Suscripciones y reservas canceladas o eliminadas a mano (monto = el de
   *  las reservas; una suscripción no tiene). */
  cancelaciones: { cantidad: number; monto: number };
  correccionesHechas: number;
  /** Correcciones que OTRA persona hizo sobre los turnos de este usuario. */
  correccionesDeOtros: number;
}

export interface ControlCajaTurno {
  usuarioId: string;
  usuarioNombre: string;
  aperturaId: number;
  cierreId: number;
  cierreFecha: string;
  caja: string;
  declarado: number;
  /** > 0 faltante, < 0 sobrante, al momento de cerrar. */
  diferencia: number;
  correccionesPosteriores: number;
  /** Hoy, con correcciones y el declarado corregido (> 0 faltante). */
  diferenciaActual?: number;
  declaradoCorregido?: { antes: number; despues: number; motivo: string } | null;
}

export interface ControlCajaDetalle {
  fecha: string;
  tipo: string;
  hechoPor: string | null;
  hechoPorNombre: string;
  turnoDe: string | null;
  turnoDeNombre: string | null;
  motivo: string;
  monto: number | null;
}

export interface ControlCajaResponse {
  fechaDesde: string;
  fechaHasta: string;
  usuarios: ControlCajaUsuario[];
  turnosConDiferencia: ControlCajaTurno[];
  detalle: ControlCajaDetalle[];
  totales: {
    cobrado: number;
    gastos: number;
    faltantes: number;
    sobrantes: number;
    anulaciones: number;
    cancelaciones: number;
    correcciones: number;
    turnos: number;
  };
}

export const getControlCajaUsuarios = (fechaDesde: string, fechaHasta: string) =>
  getGerencia<ControlCajaResponse>(
    "/reportes/caja/control-usuarios",
    { fechaDesde, fechaHasta },
    "Error al obtener el control de caja por usuario"
  );

// ---------- Perfil de los socios (Reportes Gráficos) ----------
// Socios activos a la fecha de corte (fin del mes, u hoy si no terminó) por
// sexo, edad y plan. Definiciones en api/utils/perfilSocios.js.
export interface PerfilFila {
  F: number;
  M: number;
  sinDato: number;
  total: number;
}

export interface ReportePerfilSociosResponse {
  anio: number;
  mes: number;
  fechaCorte: string;
  total: number;
  porSexo: { F: number; M: number; sinDato: number };
  /** Orden fijo; incluye "Sin fecha" y "Fecha inválida" al final. */
  porEdad: (PerfilFila & { rango: string })[];
  /** Promedio de las edades válidas; null si no hay ninguna. */
  edadPromedio: number | null;
  porPlan: (PerfilFila & { plan: string })[];
  conDatosCompletos: number;
  aCorregir: {
    clienteId: number;
    nombre: string;
    telefono: string;
    /** Cédula: distingue a dos socios con el mismo nombre. */
    ci: string;
    problemas: string[];
  }[];
}

export const getReporteGimnasioPerfilSocios = (anio: number, mes: number) =>
  fetchReporte<ReportePerfilSociosResponse>(
    "/reportes/gimnasio/perfil-socios",
    anio,
    mes
  );
