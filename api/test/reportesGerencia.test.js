// Aritmética de los reportes de gerencia "Socios para recuperar" e
// "Ingresos por plan". Qué cuenta como qué se prueba contra la base en
// test/integration/reportesGerencia.test.js; acá van validaciones y
// cálculos derivados.
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseRangoDias,
  resumirSociosRecuperar,
  armarSeguimiento,
} = require("../utils/sociosRecuperar");
const { armarIngresosPorPlan } = require("../utils/ingresosPorPlan");

describe("parseRangoDias", () => {
  test("sin parámetros usa 1 a 60 días", () => {
    assert.deepEqual(parseRangoDias({}), { diasDesde: 1, diasHasta: 60 });
  });

  test("acepta un rango válido", () => {
    assert.deepEqual(parseRangoDias({ diasDesde: "7", diasHasta: "30" }), {
      diasDesde: 7,
      diasHasta: 30,
    });
  });

  test("rechaza desde mayor que hasta", () => {
    assert.match(
      parseRangoDias({ diasDesde: "30", diasHasta: "7" }).error,
      /no puede ser mayor/
    );
  });

  test("rechaza valores no enteros, negativos o de más de 365", () => {
    for (const q of [
      { diasDesde: "abc", diasHasta: "10" },
      { diasDesde: "-1", diasHasta: "10" },
      { diasDesde: "1", diasHasta: "366" },
      { diasDesde: "1.5", diasHasta: "10" },
    ]) {
      assert.ok(parseRangoDias(q).error, JSON.stringify(q));
    }
  });
});

describe("resumirSociosRecuperar", () => {
  test("cuenta a quiénes se les puede escribir por WhatsApp", () => {
    const r = resumirSociosRecuperar([
      { planNombre: "A", telefono: "0981123456", whatsapp: "595981123456" },
      { planNombre: "A", telefono: "021123456", whatsapp: null },
    ]);
    assert.equal(r.conTelefono, 2);
    assert.equal(r.conWhatsapp, 1);
  });

  test("totales, con teléfono y cantidad por último plan", () => {
    const r = resumirSociosRecuperar([
      { planNombre: "MUSCULACION", telefono: "0981" },
      { planNombre: "MUSCULACION", telefono: "" },
      { planNombre: "DIARIO", telefono: "0982" },
      { planNombre: "MUSCULACION", telefono: null },
    ]);
    assert.equal(r.total, 4);
    assert.equal(r.conTelefono, 2);
    assert.equal(r.conWhatsapp, 0);
    assert.deepEqual(r.porPlan, [
      { planNombre: "MUSCULACION", cantidad: 3 },
      { planNombre: "DIARIO", cantidad: 1 },
    ]);
  });

  test("un teléfono de solo espacios no cuenta", () => {
    assert.equal(
      resumirSociosRecuperar([{ planNombre: "X", telefono: "   " }]).conTelefono,
      0
    );
  });

  test("cuenta a quiénes ya se contactó", () => {
    const r = resumirSociosRecuperar([
      { planNombre: "A", telefono: "0981", contacto: { veces: 2 } },
      { planNombre: "A", telefono: "0982", contacto: null },
    ]);
    assert.equal(r.conContacto, 1);
  });

  test("sin filas", () => {
    assert.deepEqual(resumirSociosRecuperar([]), {
      total: 0,
      conTelefono: 0,
      conWhatsapp: 0,
      conContacto: 0,
      porPlan: [],
    });
  });
});

describe("armarIngresosPorPlan", () => {
  const filas = [
    { planId: 1, planNombre: "MUSCULACION", planPrecio: 150000, planActivo: true, suscripciones: 10, personas: 8, ingreso: 1200000, vigentes: 20 },
    { planId: 2, planNombre: "JUIJITSU", planPrecio: 100000, planActivo: true, suscripciones: 0, personas: 0, ingreso: 0, vigentes: 0 },
    { planId: 3, planNombre: "COMBO", planPrecio: 120000, planActivo: true, suscripciones: 3, personas: 3, ingreso: 300000, vigentes: 3 },
  ];

  test("ordena por ingreso y calcula participación y promedio por persona", () => {
    const r = armarIngresosPorPlan({ filas, personasTotal: 10 });
    assert.deepEqual(
      r.planes.map((p) => [p.planNombre, p.participacionPct, p.promedioPorPersona]),
      [
        ["MUSCULACION", 80, 150000],
        ["COMBO", 20, 100000],
        ["JUIJITSU", 0, null],
      ]
    );
  });

  test("totales: ingreso, suscripciones, vigentes y personas distintas", () => {
    const r = armarIngresosPorPlan({ filas, personasTotal: 10 });
    assert.deepEqual(r.totales, {
      ingreso: 1500000,
      suscripciones: 13,
      vigentes: 23,
      personas: 10,
      promedioPorPersona: 150000,
    });
  });

  test("marca los planes activos sin ventas en el período", () => {
    const r = armarIngresosPorPlan({ filas, personasTotal: 10 });
    assert.deepEqual(r.planesSinVentas, ["JUIJITSU"]);
  });

  test("sin ingresos: participación 0 y promedios null", () => {
    const r = armarIngresosPorPlan({
      filas: [{ ...filas[1] }],
      personasTotal: 0,
    });
    assert.equal(r.planes[0].participacionPct, 0);
    assert.equal(r.totales.promedioPorPersona, null);
  });

  test("redondea promedio a guaraní entero y participación a un decimal", () => {
    const r = armarIngresosPorPlan({
      filas: [
        { ...filas[0], ingreso: 100000, personas: 3 },
        { ...filas[2], ingreso: 200000, personas: 3 },
      ],
      personasTotal: 6,
    });
    assert.deepEqual(
      r.planes.map((p) => [p.participacionPct, p.promedioPorPersona]),
      [
        [66.7, 66667],
        [33.3, 33333],
      ]
    );
  });
});

describe("armarSeguimiento", () => {
  test("porcentaje de contactados que volvieron a pagar, sin decimales", () => {
    assert.deepEqual(armarSeguimiento({ dias: 30, contactados: 12, volvieron: 5 }), {
      dias: 30,
      contactados: 12,
      volvieron: 5,
      porcentaje: 42,
    });
  });

  test("sin contactados: porcentaje null", () => {
    assert.deepEqual(armarSeguimiento({ dias: 30, contactados: 0, volvieron: 0 }), {
      dias: 30,
      contactados: 0,
      volvieron: 0,
      porcentaje: null,
    });
  });
});
