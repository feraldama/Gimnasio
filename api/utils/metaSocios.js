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
//
// SEGUIMIENTO DEL MES (pedido 2026-12-02: "si a fin de mes llegamos o no")
//   DÍA DE CORTE  Hasta qué día del mes hay datos: hoy si el mes está en
//                 curso, el último día si ya cerró, null si es un mes futuro.
//   MES ANTERIOR  Su total y lo que llevaba al mismo día de corte, para
//                 comparar parejo a mitad de mes. Con el mes cerrado se
//                 comparan los meses completos (aunque tengan otro largo).
//   RITMO         Mes en curso sin llegar a la meta: lo que falta repartido
//                 en los días que quedan, hoy incluido, redondeado para
//                 arriba (por semana sólo si queda una semana o más).
//   PROYECCIÓN    Mes en curso desde el día 8 (antes hay muy poca historia):
//                 al ritmo de lo que va del mes, cuántos serían al cierre.
//                 Es lineal; los pagos no caen parejos en el mes, así que es
//                 una referencia, no una promesa.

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

/** Desde este día del mes hay proyección al cierre. */
const DIA_MINIMO_PROYECCION = 8;

/** Mes anterior a (anio, mes). */
function mesAnteriorDe(anio, mes) {
  return mes === 1 ? { anio: anio - 1, mes: 12 } : { anio, mes: mes - 1 };
}

/** Personas por semana (S1..S4) a partir de filas { dia, personas }. */
function porSemana(filas) {
  const semanas = [0, 0, 0, 0];
  for (const f of filas || []) {
    semanas[semanaDelMes(Number(f.dia)) - 1] += Number(f.personas) || 0;
  }
  return semanas;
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
function armarMetaSocios({ anio, mes, meta, hoy, filas, filasMesAnterior }) {
  const m = Number(meta) || 0;
  const semanas = porSemana(filas);
  const semanasAnt = porSemana(filasMesAnterior);

  let acumulado = 0;
  let acumuladoAnt = 0;
  const data = semanas.map((personas, i) => {
    acumulado += personas;
    acumuladoAnt += semanasAnt[i];
    return {
      semana: `S${i + 1}`,
      personas,
      acumulado,
      metaPct: pctMeta(acumulado, m),
      acumuladoMesAnterior: acumuladoAnt,
    };
  });

  const total = acumulado;
  const { desde, ultimoDia } = rangoMes(anio, mes);
  const diasDelMes = Number(ultimoDia.slice(8, 10));
  const enCurso = hoy >= desde && hoy <= ultimoDia;
  let diaCorte = null;
  if (enCurso) diaCorte = Number(hoy.slice(8, 10));
  else if (hoy > ultimoDia) diaCorte = diasDelMes;

  const ant = mesAnteriorDe(anio, mes);
  let alMismoDia = null;
  if (enCurso) {
    alMismoDia = (filasMesAnterior || [])
      .filter((f) => Number(f.dia) <= diaCorte)
      .reduce((s, f) => s + (Number(f.personas) || 0), 0);
  } else if (diaCorte !== null) {
    alMismoDia = acumuladoAnt; // mes cerrado: meses completos
  }
  const mesAnterior = { ...ant, total: acumuladoAnt, alMismoDia };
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
    enCurso,
    diaCorte,
    mesAnterior,
    ritmo: ritmoNecesario({ enCurso, meta: m, total, diaCorte, diasDelMes }),
    proyeccion: proyectar({ enCurso, meta: m, total, diaCorte, diasDelMes }),
  };
}

/** Cuántas personas por día (y por semana) hacen falta para llegar. */
function ritmoNecesario({ enCurso, meta, total, diaCorte, diasDelMes }) {
  if (!enCurso || !(meta > 0) || total >= meta) return null;
  const faltan = meta - total;
  const diasRestantes = diasDelMes - diaCorte + 1;
  return {
    diasRestantes,
    porDia: Math.ceil(faltan / diasRestantes),
    porSemana: diasRestantes >= 7 ? Math.ceil((faltan * 7) / diasRestantes) : null,
  };
}

/** Al ritmo de lo que va del mes, cuántos serían al cierre. */
function proyectar({ enCurso, meta, total, diaCorte, diasDelMes }) {
  if (!enCurso || !(meta > 0) || diaCorte < DIA_MINIMO_PROYECCION) return null;
  const proyectado = Math.round((total / diaCorte) * diasDelMes);
  return { proyectado, llega: proyectado >= meta };
}

module.exports = {
  DIA_MINIMO_PROYECCION,
  semanaDelMes,
  rangoMes,
  mesAnteriorDe,
  armarMetaSocios,
};
