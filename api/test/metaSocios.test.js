// Aritmética del reporte "Meta de socios del mes". Qué cuenta como persona
// que pagó (y en qué semana) se prueba contra la base en
// test/integration/metaSocios.test.js; acá van los cálculos derivados.
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { armarMetaSocios, rangoMes } = require("../utils/metaSocios");

describe("rangoMes", () => {
  test("desde el día 1 hasta el 1 del mes siguiente", () => {
    assert.deepEqual(rangoMes(2026, 11), {
      desde: "2026-11-01",
      hasta: "2026-12-01",
      ultimoDia: "2026-11-30",
    });
  });

  test("diciembre cruza de año", () => {
    assert.deepEqual(rangoMes(2026, 12), {
      desde: "2026-12-01",
      hasta: "2027-01-01",
      ultimoDia: "2026-12-31",
    });
  });
});

describe("armarMetaSocios", () => {
  const base = { anio: 2026, mes: 11, meta: 200, hoy: "2026-12-15" };

  test("agrupa por semana del mes y acumula", () => {
    const r = armarMetaSocios({
      ...base,
      filas: [
        { dia: 1, personas: 10 },
        { dia: 7, personas: 5 },
        { dia: 8, personas: 20 },
        { dia: 21, personas: 3 },
        { dia: 22, personas: 1 },
        { dia: 30, personas: 2 },
      ],
    });
    assert.deepEqual(
      r.data.map((s) => [s.semana, s.personas, s.acumulado]),
      [
        ["S1", 15, 15],
        ["S2", 20, 35],
        ["S3", 3, 38],
        ["S4", 3, 41],
      ]
    );
    assert.equal(r.totalPersonas, 41);
  });

  test("porcentaje de la meta acumulado por semana", () => {
    const r = armarMetaSocios({
      ...base,
      filas: [
        { dia: 2, personas: 50 },
        { dia: 10, personas: 50 },
      ],
    });
    assert.deepEqual(
      r.data.map((s) => s.metaPct),
      [25, 50, 50, 50]
    );
    assert.equal(r.metaPct, 50);
  });

  test("mes cerrado sin llegar: no_cumplida y cuántos faltaron", () => {
    const r = armarMetaSocios({ ...base, filas: [{ dia: 3, personas: 122 }] });
    assert.equal(r.estado, "no_cumplida");
    assert.equal(r.faltan, 78);
  });

  test("llegar a la meta es cumplida aunque el mes siga abierto", () => {
    const r = armarMetaSocios({
      ...base,
      hoy: "2026-11-20",
      filas: [{ dia: 3, personas: 200 }],
    });
    assert.equal(r.estado, "cumplida");
    assert.equal(r.faltan, 0);
  });

  test("mes en curso sin llegar todavía: en_curso", () => {
    const r = armarMetaSocios({
      ...base,
      hoy: "2026-11-30",
      filas: [{ dia: 3, personas: 150 }],
    });
    assert.equal(r.estado, "en_curso");
    assert.equal(r.faltan, 50);
  });

  test("sin meta definida (0): estado sin_meta y porcentajes null", () => {
    const r = armarMetaSocios({
      ...base,
      meta: 0,
      filas: [{ dia: 3, personas: 10 }],
    });
    assert.equal(r.estado, "sin_meta");
    assert.equal(r.metaPct, null);
    assert.equal(r.faltan, null);
    assert.equal(r.data[0].metaPct, null);
  });

  test("sin filas: cuatro semanas en cero", () => {
    const r = armarMetaSocios({ ...base, filas: [] });
    assert.equal(r.data.length, 4);
    assert.equal(r.totalPersonas, 0);
    assert.equal(r.faltan, 200);
  });

  test("sin mes anterior: mesAnterior en cero", () => {
    const r = armarMetaSocios({ ...base, filas: [] });
    assert.deepEqual(r.mesAnterior, { anio: 2026, mes: 10, total: 0, alMismoDia: 0 });
  });
});

// Mes en curso: noviembre de 2026 (30 días), meta 200.
describe("armarMetaSocios: ritmo, proyección y mes anterior", () => {
  const nov = { anio: 2026, mes: 11, meta: 200 };
  const octubre = [
    { dia: 2, personas: 30 },
    { dia: 10, personas: 40 },
    { dia: 25, personas: 50 },
  ];

  test("mes anterior: total y acumulado hasta el mismo día del mes", () => {
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-11-10",
      filas: [{ dia: 3, personas: 60 }],
      filasMesAnterior: octubre,
    });
    assert.equal(r.diaCorte, 10);
    assert.deepEqual(r.mesAnterior, { anio: 2026, mes: 10, total: 120, alMismoDia: 70 });
    assert.deepEqual(
      r.data.map((s) => s.acumuladoMesAnterior),
      [30, 70, 70, 120]
    );
  });

  test("enero compara contra diciembre del año anterior", () => {
    const r = armarMetaSocios({
      anio: 2027, mes: 1, meta: 200, hoy: "2027-01-05", filas: [],
      filasMesAnterior: [{ dia: 4, personas: 7 }],
    });
    assert.deepEqual(r.mesAnterior, { anio: 2026, mes: 12, total: 7, alMismoDia: 7 });
  });

  test("ritmo necesario: lo que falta repartido en los días que quedan (hoy incluido)", () => {
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-11-21",
      filas: [{ dia: 3, personas: 130 }],
    });
    // Del 21 al 30 quedan 10 días; faltan 70.
    assert.deepEqual(r.ritmo, { diasRestantes: 10, porDia: 7, porSemana: 49 });
  });

  test("ritmo redondea para arriba y sin semana si queda menos de una", () => {
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-11-28",
      filas: [{ dia: 3, personas: 190 }],
    });
    // Del 28 al 30 quedan 3 días; faltan 10 → 4 por día.
    assert.deepEqual(r.ritmo, { diasRestantes: 3, porDia: 4, porSemana: null });
  });

  test("proyección lineal al cierre desde el día 8", () => {
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-11-10",
      filas: [{ dia: 3, personas: 60 }],
    });
    // 60 en 10 días → 6 por día × 30 = 180.
    assert.deepEqual(r.proyeccion, { proyectado: 180, llega: false });
  });

  test("proyección que llega a la meta", () => {
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-11-15",
      filas: [{ dia: 3, personas: 110 }],
    });
    assert.deepEqual(r.proyeccion, { proyectado: 220, llega: true });
  });

  test("antes del día 8 no hay proyección (muy poca historia), sí ritmo", () => {
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-11-07",
      filas: [{ dia: 3, personas: 60 }],
    });
    assert.equal(r.proyeccion, null);
    assert.deepEqual(r.ritmo, { diasRestantes: 24, porDia: 6, porSemana: 41 });
  });

  test("meta cumplida en curso: sin ritmo, con proyección", () => {
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-11-15",
      filas: [{ dia: 3, personas: 200 }],
    });
    assert.equal(r.ritmo, null);
    assert.deepEqual(r.proyeccion, { proyectado: 400, llega: true });
  });

  test("mes cerrado: sin ritmo ni proyección; compara mes completo", () => {
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-12-02",
      filas: [{ dia: 3, personas: 150 }],
      filasMesAnterior: octubre,
    });
    assert.equal(r.ritmo, null);
    assert.equal(r.proyeccion, null);
    assert.equal(r.enCurso, false);
    assert.equal(r.diaCorte, 30);
    assert.deepEqual(r.mesAnterior, { anio: 2026, mes: 10, total: 120, alMismoDia: 120 });
  });

  test("mes cerrado más corto que el anterior: compara meses completos", () => {
    // Noviembre tiene 30 días; lo pagado el 31 de octubre también cuenta.
    const r = armarMetaSocios({
      ...nov,
      hoy: "2026-12-02",
      filas: [],
      filasMesAnterior: [{ dia: 31, personas: 4 }],
    });
    assert.equal(r.mesAnterior.alMismoDia, 4);
  });

  test("enCurso sólo mientras hoy cae dentro del mes", () => {
    const r = (hoy) => armarMetaSocios({ ...nov, hoy, filas: [] }).enCurso;
    assert.deepEqual(
      [r("2026-10-31"), r("2026-11-01"), r("2026-11-30"), r("2026-12-01")],
      [false, true, true, false]
    );
  });

  test("mes futuro: en_curso pero sin corte, ritmo ni proyección", () => {
    const r = armarMetaSocios({ ...nov, hoy: "2026-10-20", filas: [] });
    assert.equal(r.diaCorte, null);
    assert.equal(r.ritmo, null);
    assert.equal(r.proyeccion, null);
    assert.equal(r.mesAnterior.alMismoDia, null);
  });

  test("sin meta: sin ritmo ni proyección", () => {
    const r = armarMetaSocios({
      ...nov, meta: 0, hoy: "2026-11-15", filas: [{ dia: 3, personas: 10 }],
    });
    assert.equal(r.ritmo, null);
    assert.equal(r.proyeccion, null);
  });
});

