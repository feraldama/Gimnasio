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
