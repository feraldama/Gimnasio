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
});
