// Reporte "Meta de socios del mes": cuántas PERSONAS DISTINTAS pagaron en el
// mes, semana a semana, contra una meta mensual (META_SOCIOS_MENSUAL).
//
// Pedido del cliente (2026-12-01): "La meta es 200 personas. Semanalmente
// quieren ver cuántos son de los 200, y si a fin de mes llegamos o no".
//
// DEFINICIONES
//   PERSONA QUE PAGÓ  Cliente con al menos un pago (pago.PagoFecha) en el mes
//                     sobre una suscripción no anulada (estado <> 'C'). Cuenta
//                     socios nuevos y renovaciones por igual, pero UNA sola vez
//                     por persona aunque pague varias veces o varios planes.
//   SEMANA            La de su PRIMER pago del mes, con los mismos cortes
//                     fijos que el reporte de ocupación (1-7, 8-14, 15-21,
//                     22-fin). Así el acumulado de S4 es el total del mes.
//
// El día de cada pago es su día de trabajo (sqlDiaOperativoPago en
// utils/diaOperativo.js), igual que en el Tablero mensual: un cobro de
// madrugada antes de la hora de corte cuenta para el día anterior.

/** Día 1-31 → semana 1..4. Del 22 a fin de mes es siempre la S4. */
function semanaDelMes(dia) {
  if (dia <= 7) return 1;
  if (dia <= 14) return 2;
  if (dia <= 21) return 3;
  return 4;
}

const pad = (n) => String(n).padStart(2, "0");

/** Rango [desde, hasta) del mes en YYYY-MM-DD, más su último día. */
function rangoMes(anio, mes) {
  const sigAnio = mes === 12 ? anio + 1 : anio;
  const sigMes = mes === 12 ? 1 : mes + 1;
  const dias = new Date(anio, mes, 0).getDate();
  return {
    desde: `${anio}-${pad(mes)}-01`,
    hasta: `${sigAnio}-${pad(sigMes)}-01`,
    ultimoDia: `${anio}-${pad(mes)}-${pad(dias)}`,
  };
}

/** % de la meta con un decimal; null sin meta (0 = "sin meta definida"). */
function pctMeta(valor, meta) {
  if (!(meta > 0)) return null;
  return Number(((valor / meta) * 100).toFixed(1));
}

/**
 * Arma la respuesta a partir de las filas { dia, personas } (personas cuyo
 * primer pago del mes cae ese día).
 *
 * estado:
 *   cumplida     llegó a la meta (aunque el mes siga abierto)
 *   en_curso     todavía no llegó y el mes no terminó (hoy <= último día)
 *   no_cumplida  el mes terminó sin llegar
 *   sin_meta     META_SOCIOS_MENSUAL en 0
 */
function armarMetaSocios({ anio, mes, meta, hoy, filas }) {
  const m = Number(meta) || 0;
  const semanas = [0, 0, 0, 0];
  for (const f of filas || []) {
    semanas[semanaDelMes(Number(f.dia)) - 1] += Number(f.personas) || 0;
  }

  let acumulado = 0;
  const data = semanas.map((personas, i) => {
    acumulado += personas;
    return {
      semana: `S${i + 1}`,
      personas,
      acumulado,
      metaPct: pctMeta(acumulado, m),
    };
  });

  const total = acumulado;
  const { ultimoDia } = rangoMes(anio, mes);
  let estado;
  if (!(m > 0)) estado = "sin_meta";
  else if (total >= m) estado = "cumplida";
  else if (hoy <= ultimoDia) estado = "en_curso";
  else estado = "no_cumplida";

  return {
    anio,
    mes,
    meta: m,
    data,
    totalPersonas: total,
    metaPct: pctMeta(total, m),
    faltan: m > 0 ? Math.max(m - total, 0) : null,
    estado,
  };
}

module.exports = { semanaDelMes, rangoMes, armarMetaSocios };
