// Reporte de gerencia "Ingresos por plan": cuánto deja cada plan en un
// período y cuánto pesa en el total. Sirve para decidir qué planes
// promocionar, cambiar de precio o sacar.
//
// DEFINICIONES (por plan, en el período)
//   INGRESO        Suma de pagos cobrados en el período, por día de trabajo
//                  (sqlDiaOperativoPago), igual que la línea Gimnasio del
//                  Tablero mensual: el total del reporte cierra contra ella.
//                  Incluye pagos de suscripciones anuladas, como el Tablero,
//                  porque es plata que entró.
//   SUSCRIPCIONES  Suscripciones distintas con al menos un pago en el período.
//   PERSONAS       Clientes distintos que pagaron ese plan en el período. El
//                  total general de personas se calcula aparte (distintas en
//                  todo el período): una persona con dos planes suma en cada
//                  plan pero una sola vez en el total.
//   VIGENTES       Clientes con una suscripción no anulada de ese plan que
//                  cubre la fecha "hasta" del período (foto al cierre).
//
// Se listan los planes activos aunque no hayan vendido nada (ese es justo el
// dato que interesa) y los inactivos sólo si tuvieron pagos.

function participacion(valor, total) {
  if (!(total > 0)) return 0;
  return Number(((valor / total) * 100).toFixed(1));
}

function promedio(ingreso, personas) {
  if (!(personas > 0)) return null;
  return Math.round(ingreso / personas);
}

/**
 * @param {{ filas: Array<{planId:number, planNombre:string, planPrecio:number,
 *   planActivo:boolean, suscripciones:number, personas:number,
 *   ingreso:number, vigentes:number}>, personasTotal: number }} args
 */
function armarIngresosPorPlan({ filas, personasTotal }) {
  const lista = (filas || []).map((f) => ({
    planId: Number(f.planId),
    planNombre: f.planNombre,
    planPrecio: Number(f.planPrecio) || 0,
    planActivo: Boolean(f.planActivo),
    suscripciones: Number(f.suscripciones) || 0,
    personas: Number(f.personas) || 0,
    ingreso: Number(f.ingreso) || 0,
    vigentes: Number(f.vigentes) || 0,
  }));

  const ingresoTotal = lista.reduce((s, p) => s + p.ingreso, 0);
  const planes = lista
    .map((p) => ({
      ...p,
      participacionPct: participacion(p.ingreso, ingresoTotal),
      promedioPorPersona: promedio(p.ingreso, p.personas),
    }))
    .sort(
      (a, b) =>
        b.ingreso - a.ingreso ||
        b.suscripciones - a.suscripciones ||
        a.planNombre.localeCompare(b.planNombre)
    );

  const personas = Number(personasTotal) || 0;
  return {
    planes,
    planesSinVentas: planes
      .filter((p) => p.planActivo && p.suscripciones === 0)
      .map((p) => p.planNombre),
    totales: {
      ingreso: ingresoTotal,
      suscripciones: planes.reduce((s, p) => s + p.suscripciones, 0),
      vigentes: planes.reduce((s, p) => s + p.vigentes, 0),
      personas,
      promedioPorPersona: promedio(ingresoTotal, personas),
    },
  };
}

module.exports = { armarIngresosPorPlan };
