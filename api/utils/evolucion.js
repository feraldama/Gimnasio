// Evolución de los últimos 12 meses (sección del Tablero mensual).
//
// El Tablero compara un mes sólo contra el anterior, y con eso no se ve si
// una caída es estacional o una tendencia. Esta serie junta, mes por mes,
// las cifras que gerencia mira para decidir.
//
// Cada mes sale de los MISMOS cálculos que el resto de la pantalla, así que
// cualquier punto de la serie coincide con el Tablero de ese mes:
//   ingresos por línea y egresos  → totalesDeMes (tablero.controller)
//   activos al cierre, altas, bajas → contarMes (tablero.controller)
//   personas que pagaron          → Pago.personasQuePagaronPorDia (misma
//                                   definición que Meta de socios)
//
// INGRESO POR PERSONA = ingreso de GIMNASIO / personas que pagaron. Es el
// ticket promedio del socio; cancha y cantina no entran porque no se cobran
// por socio.

const MESES_CORTOS = [
  "ene", "feb", "mar", "abr", "may", "jun",
  "jul", "ago", "sep", "oct", "nov", "dic",
];

/** Los `n` meses que terminan en (anio, mes), del más viejo al más nuevo. */
function ultimosMeses(anio, mes, n = 12) {
  const out = [];
  let a = anio;
  let m = mes;
  for (let i = 0; i < n; i++) {
    out.unshift({ anio: a, mes: m });
    m -= 1;
    if (m === 0) {
      m = 12;
      a -= 1;
    }
  }
  return out;
}

const etiquetaMes = (anio, mes) =>
  `${MESES_CORTOS[mes - 1]} ${String(anio).slice(-2)}`;

/**
 * @param {{ meses: Array<{ anio:number, mes:number,
 *   totales: { gimnasio:number, cancha:number, cantina:number,
 *              egresosPorCategoria: Array<{monto:number}> },
 *   socios: { activosFin:number, altas:number, bajas:number },
 *   personasPagaron: number }>, hoy: string }} args  hoy en 'YYYY-MM-DD'
 */
function armarEvolucion({ meses, hoy }) {
  const mesHoy = String(hoy).slice(0, 7);

  const serie = (meses || []).map((x) => {
    const gimnasio = Number(x.totales.gimnasio) || 0;
    const cancha = Number(x.totales.cancha) || 0;
    const cantina = Number(x.totales.cantina) || 0;
    const total = gimnasio + cancha + cantina;
    const egresos = (x.totales.egresosPorCategoria || []).reduce(
      (s, c) => s + (Number(c.monto) || 0),
      0
    );
    const personas = Number(x.personasPagaron) || 0;
    const enCurso = `${x.anio}-${String(x.mes).padStart(2, "0")}` === mesHoy;
    return {
      anio: x.anio,
      mes: x.mes,
      etiqueta: etiquetaMes(x.anio, x.mes),
      enCurso,
      ingresos: { gimnasio, cancha, cantina, total },
      egresos,
      resultado: total - egresos,
      personasPagaron: personas,
      // Los activos se miden el último día del mes; en el mes en curso ese día
      // no llegó y la cifra daría ~0 (nadie tiene cobertura cargada hasta
      // fin de mes todavía), que en el gráfico se leería como un derrumbe.
      activosFin: enCurso ? null : Number(x.socios.activosFin) || 0,
      altas: Number(x.socios.altas) || 0,
      bajas: Number(x.socios.bajas) || 0,
      ingresoPorPersona: personas > 0 ? Math.round(gimnasio / personas) : null,
    };
  });

  const conDatos = serie.filter((m) => m.ingresos.total > 0 || m.egresos > 0);
  const cerrados = conDatos.filter((m) => !m.enCurso);
  const ingresoTotal = serie.reduce((s, m) => s + m.ingresos.total, 0);
  const egresoTotal = serie.reduce((s, m) => s + m.egresos, 0);
  const mejor = cerrados.reduce(
    (b, m) => (b === null || m.ingresos.total > b.ingresos.total ? m : b),
    null
  );

  return {
    meses: serie,
    resumen: {
      ingresoTotal,
      egresoTotal,
      resultadoTotal: ingresoTotal - egresoTotal,
      mesesConDatos: conDatos.length,
      // Sólo meses cerrados con datos: el mes en curso está incompleto y los
      // meses previos a usar el sistema darían un promedio artificialmente bajo.
      promedioIngresoMensual: cerrados.length
        ? Math.round(
            cerrados.reduce((s, m) => s + m.ingresos.total, 0) / cerrados.length
          )
        : null,
      mejorMes: mejor
        ? { etiqueta: mejor.etiqueta, ingreso: mejor.ingresos.total }
        : null,
    },
  };
}

module.exports = { ultimosMeses, armarEvolucion };
