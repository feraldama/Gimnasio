/** Historial de cuentas cerradas: reglas puras (sin React), probadas en test/. */

interface CuentaCerrada {
  CuentaAbiertaEstado: string;
  /** Lo anotado. */
  total: number;
  /** Total de la venta con que se cerró; null en las anuladas. */
  cobrado?: number | null;
}

/** Monto de una cuenta cerrada: lo que se cobró (puede no ser lo anotado); sin venta, lo anotado. */
export function montoCerrada(c: CuentaCerrada): number {
  return c.cobrado != null ? Number(c.cobrado) : Number(c.total);
}

interface Grupo {
  cantidad: number;
  total: number;
}

/** Cuántas cuentas y cuánta plata se cobraron, se pasaron a crédito y se anularon (lo cobrado; las anuladas, lo anotado). */
export function resumenCerradas(cuentas: CuentaCerrada[]) {
  const grupo = (estado: string): Grupo => {
    const delEstado = cuentas.filter((c) => c.CuentaAbiertaEstado === estado);
    return { cantidad: delEstado.length, total: delEstado.reduce((a, c) => a + montoCerrada(c), 0) };
  };
  return { cobradas: grupo("C"), credito: grupo("R"), anuladas: grupo("X") };
}

/** Cómo se cobró la venta de una cuenta cerrada (la API lo saca de la caja). */
export interface PagosCuenta {
  efectivo: number;
  pos: number;
  voucher: number;
  transferencia: number;
  /** Lo que se pasó a la cuenta del cliente. */
  credito: number;
}

const FORMAS: [keyof PagosCuenta, string][] = [
  ["efectivo", "Efectivo"],
  ["transferencia", "Transferencia"],
  ["pos", "POS"],
  ["voucher", "Voucher"],
  ["credito", "A su cuenta"],
];

/** Las formas de pago usadas, en orden fijo, para mostrar "Efectivo 10.000 · Transferencia 88.000". */
export function partesPago(pagos: PagosCuenta | null | undefined): { forma: string; monto: number }[] {
  if (!pagos) return [];
  return FORMAS.filter(([k]) => Number(pagos[k]) > 0).map(([k, forma]) => ({ forma, monto: Number(pagos[k]) }));
}

/** Total del día por forma de pago (para el cierre); las anuladas no tienen pagos. */
export function sumarPagos(cuentas: { pagos?: PagosCuenta | null }[]): PagosCuenta {
  const suma: PagosCuenta = { efectivo: 0, pos: 0, voucher: 0, transferencia: 0, credito: 0 };
  for (const c of cuentas) {
    if (!c.pagos) continue;
    for (const [k] of FORMAS) suma[k] += Number(c.pagos[k]) || 0;
  }
  return suma;
}

/** "AAAA-MM-DD" del día en la hora de la compu (toISOString daría el de UTC). */
export function diaLocal(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---- Cerradas por turno de caja (de la apertura al cierre, aunque pase la medianoche) ----

export interface TurnoCaja {
  /** Id de la apertura de caja. */
  id: number;
  caja: string | null;
  usuario: string;
  apertura: string;
  /** null: la caja sigue abierta. */
  cierre: string | null;
  /** Cuentas cerradas en el turno. */
  cantidad: number;
  /** Es del usuario que está mirando. */
  propio: boolean;
}

/**
 * Turno que se muestra al entrar: el último propio con cuentas (recién cerrada
 * y reabierta la caja, el nuevo está vacío); sin turnos propios, el del local.
 * Vienen del más nuevo al más viejo.
 */
export function turnoInicial(turnos: TurnoCaja[]): number | null {
  const propios = turnos.filter((t) => t.propio);
  const lista = propios.length ? propios : turnos;
  return (lista.find((t) => t.cantidad > 0) ?? lista[0])?.id ?? null;
}

/** Ventas del turno que no pasaron por una cuenta (POS directo). */
export interface VentasDirectas {
  cantidad: number;
  total: number;
  pagos: PagosCuenta;
}

/** Todo lo vendido en el turno: las cuentas (sin las anuladas) más las ventas directas. */
export function totalTurno(
  cuentas: (CuentaCerrada & { pagos?: PagosCuenta | null })[],
  directas: VentasDirectas,
): { total: number; pagos: PagosCuenta } {
  const r = resumenCerradas(cuentas);
  return {
    total: r.cobradas.total + r.credito.total + directas.total,
    pagos: sumarPagos([...cuentas, directas]),
  };
}

/** "19/12 18:16 a 20/12 12:32 · Seba · 36 cuentas"; si cerró el mismo día, la fecha va una sola vez. */
export function textoTurno(t: TurnoCaja): string {
  const partes = (f: string) => {
    const d = new Date(f);
    const pad = (n: number) => String(n).padStart(2, "0");
    return { dia: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`, hora: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
  };
  const a = partes(t.apertura);
  let rango = `${a.dia} ${a.hora}, sin cerrar`;
  if (t.cierre) {
    const c = partes(t.cierre);
    const mismoDia = diaLocal(new Date(t.apertura)) === diaLocal(new Date(t.cierre));
    rango = `${a.dia} ${a.hora} a ${mismoDia ? "" : `${c.dia} `}${c.hora}`;
  }
  return `${rango} · ${t.usuario} · ${t.cantidad} ${t.cantidad === 1 ? "cuenta" : "cuentas"}`;
}

// ---- Cuentas abiertas de días anteriores ("reclamarles al día siguiente") ----

/** Días calendario (en la hora de la compu) desde que se abrió la cuenta, y su texto. */
export function antiguedad(fechaApertura: string, hoy: Date = new Date()): { dias: number; texto: string | null } {
  const f = new Date(fechaApertura);
  if (isNaN(f.getTime())) return { dias: 0, texto: null };
  const dia = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const dias = Math.max(0, Math.round((dia(hoy) - dia(f)) / 86400000));
  return { dias, texto: dias === 0 ? null : dias === 1 ? "Abierta ayer" : `Abierta hace ${dias} días` };
}

interface CuentaConFecha {
  CuentaAbiertaFecha: string;
  total: number;
}

/** Las de días anteriores primero (la más vieja arriba); las de hoy quedan en su orden. */
export function ordenarPorAntiguedad<T extends CuentaConFecha>(cuentas: T[], hoy: Date = new Date()): T[] {
  return cuentas
    .map((c, i) => ({ c, i, dias: antiguedad(c.CuentaAbiertaFecha, hoy).dias }))
    .sort((a, b) => b.dias - a.dias || a.i - b.i)
    .map((x) => x.c);
}

/** Cuántas cuentas de días anteriores siguen sin cobrar y cuánto suman. */
export function resumenDiasAnteriores(cuentas: CuentaConFecha[], hoy: Date = new Date()) {
  const viejas = cuentas.filter((c) => antiguedad(c.CuentaAbiertaFecha, hoy).dias > 0);
  return { cantidad: viejas.length, total: viejas.reduce((a, c) => a + Number(c.total), 0) };
}
