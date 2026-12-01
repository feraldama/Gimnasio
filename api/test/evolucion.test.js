// Aritmética de la Evolución de los últimos 12 meses (Tablero mensual). Las
// cifras de cada mes salen de los mismos cálculos del Tablero y de
// Crecimiento, probados en sus propios tests; acá van la serie de meses y
// los derivados.
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { ultimosMeses, armarEvolucion } = require("../utils/evolucion");

describe("ultimosMeses", () => {
  test("12 meses terminando en el pedido, del más viejo al más nuevo", () => {
    const m = ultimosMeses(2026, 11);
    assert.equal(m.length, 12);
    assert.deepEqual(m[0], { anio: 2025, mes: 12 });
    assert.deepEqual(m[11], { anio: 2026, mes: 11 });
  });

  test("cruza de año hacia atrás", () => {
    const m = ultimosMeses(2026, 2, 4);
    assert.deepEqual(m, [
      { anio: 2025, mes: 11 },
      { anio: 2025, mes: 12 },
      { anio: 2026, mes: 1 },
      { anio: 2026, mes: 2 },
    ]);
  });
});

describe("armarEvolucion", () => {
  const mes = (anio, m, o = {}) => ({
    anio,
    mes: m,
    totales: {
      gimnasio: o.gimnasio ?? 0,
      cancha: o.cancha ?? 0,
      cantina: o.cantina ?? 0,
      egresosPorCategoria: o.egresos ?? [],
    },
    socios: { activosFin: o.activos ?? 0, altas: o.altas ?? 0, bajas: o.bajas ?? 0 },
    personasPagaron: o.personas ?? 0,
  });

  test("total de ingresos, egresos y resultado por mes", () => {
    const r = armarEvolucion({
      meses: [
        mes(2026, 10, {
          gimnasio: 1000,
          cancha: 500,
          cantina: 200,
          egresos: [
            { categoria: "SUELDOS", monto: 300 },
            { categoria: "LUZ", monto: 100 },
          ],
        }),
      ],
      hoy: "2026-12-01",
    });
    const o = r.meses[0];
    assert.deepEqual(o.ingresos, { gimnasio: 1000, cancha: 500, cantina: 200, total: 1700 });
    assert.equal(o.egresos, 400);
    assert.equal(o.resultado, 1300);
  });

  test("socios e ingreso de gimnasio por persona que pagó", () => {
    const r = armarEvolucion({
      meses: [mes(2026, 11, { gimnasio: 1000, personas: 3, activos: 10, altas: 4, bajas: 1 })],
      hoy: "2026-12-01",
    });
    const o = r.meses[0];
    assert.equal(o.personasPagaron, 3);
    assert.equal(o.activosFin, 10);
    assert.equal(o.altas, 4);
    assert.equal(o.bajas, 1);
    assert.equal(o.ingresoPorPersona, 333);
  });

  test("sin personas que pagaron, el ingreso por persona es null", () => {
    const r = armarEvolucion({ meses: [mes(2026, 11)], hoy: "2026-12-01" });
    assert.equal(r.meses[0].ingresoPorPersona, null);
  });

  test("marca el mes en curso y le pone etiqueta corta", () => {
    const r = armarEvolucion({
      meses: [mes(2026, 11), mes(2026, 12)],
      hoy: "2026-12-15",
    });
    assert.deepEqual(
      r.meses.map((m) => [m.etiqueta, m.enCurso]),
      [
        ["nov 26", false],
        ["dic 26", true],
      ]
    );
  });

  test("el mes en curso no tiene activos al cierre (todavía no cerró)", () => {
    const r = armarEvolucion({
      meses: [mes(2026, 11, { activos: 116 }), mes(2026, 12, { activos: 0 })],
      hoy: "2026-12-01",
    });
    assert.deepEqual(
      r.meses.map((m) => m.activosFin),
      [116, null]
    );
  });

  test("resumen: totales de la serie y promedio de los meses cerrados con datos", () => {
    const r = armarEvolucion({
      meses: [
        mes(2026, 9), // sin datos: no entra al promedio
        mes(2026, 10, { gimnasio: 1000, egresos: [{ categoria: "X", monto: 100 }] }),
        mes(2026, 11, { gimnasio: 3000 }),
        mes(2026, 12, { gimnasio: 50 }), // en curso: no entra al promedio
      ],
      hoy: "2026-12-01",
    });
    assert.deepEqual(r.resumen, {
      ingresoTotal: 4050,
      egresoTotal: 100,
      resultadoTotal: 3950,
      mesesConDatos: 3,
      promedioIngresoMensual: 2000,
      mejorMes: { etiqueta: "nov 26", ingreso: 3000 },
    });
  });

  test("resumen sin meses cerrados con datos: promedio y mejor mes null", () => {
    const r = armarEvolucion({ meses: [mes(2026, 12, { gimnasio: 50 })], hoy: "2026-12-01" });
    assert.equal(r.resumen.promedioIngresoMensual, null);
    assert.equal(r.resumen.mejorMes, null);
  });
});
