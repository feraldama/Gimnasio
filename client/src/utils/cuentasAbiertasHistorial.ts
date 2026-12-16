/** Historial de cuentas cerradas: reglas puras (sin React), probadas en test/. */

interface CuentaCerrada {
  CuentaAbiertaEstado: string;
  total: number;
}

interface Grupo {
  cantidad: number;
  total: number;
}

/** Cuántas cuentas y cuánta plata se cobraron, se pasaron a crédito y se anularon. */
export function resumenCerradas(cuentas: CuentaCerrada[]) {
  const grupo = (estado: string): Grupo => {
    const delEstado = cuentas.filter((c) => c.CuentaAbiertaEstado === estado);
    return { cantidad: delEstado.length, total: delEstado.reduce((a, c) => a + Number(c.total), 0) };
  };
  return { cobradas: grupo("C"), credito: grupo("R"), anuladas: grupo("X") };
}

/** "AAAA-MM-DD" del día en la hora de la compu (toISOString daría el de UTC). */
export function diaLocal(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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
