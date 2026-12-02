// Armado del reporte "Perfil de los socios". Qué socio cuenta como activo se
// prueba contra la base en test/integration/perfilSocios.test.js; acá van
// edad, rangos, sexo y totales.
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  fechaDeCorte,
  edadEn,
  rangoDeEdad,
  sexoNormalizado,
  armarPerfil,
  RANGOS,
} = require("../utils/perfilSocios");

describe("fechaDeCorte", () => {
  test("mes cerrado: su último día", () => {
    assert.equal(fechaDeCorte(2026, 11, "2026-12-15"), "2026-11-30");
  });
  test("mes en curso: hoy (a fin de mes todavía no hay coberturas cargadas)", () => {
    assert.equal(fechaDeCorte(2026, 12, "2026-12-15"), "2026-12-15");
  });
  test("mes futuro: hoy", () => {
    assert.equal(fechaDeCorte(2027, 3, "2026-12-15"), "2026-12-15");
  });
});

describe("edadEn", () => {
  test("años cumplidos a la fecha", () => {
    assert.equal(edadEn("1990-06-15", "2026-06-14"), 35);
    assert.equal(edadEn("1990-06-15", "2026-06-15"), 36);
  });
  test("sin fecha (vacía o 1900-01-01 del import) es null", () => {
    assert.equal(edadEn(null, "2026-11-30"), null);
    assert.equal(edadEn("", "2026-11-30"), null);
    assert.equal(edadEn("1900-01-01", "2026-11-30"), null);
  });
  test("fecha futura da edad negativa (dato inválido)", () => {
    assert.equal(edadEn("2026-12-27", "2026-11-30"), -1);
  });
});

describe("rangoDeEdad", () => {
  test("rangos", () => {
    assert.equal(rangoDeEdad(15), "Menos de 18");
    assert.equal(rangoDeEdad(18), "18 a 24");
    assert.equal(rangoDeEdad(24), "18 a 24");
    assert.equal(rangoDeEdad(25), "25 a 34");
    assert.equal(rangoDeEdad(44), "35 a 44");
    assert.equal(rangoDeEdad(54), "45 a 54");
    assert.equal(rangoDeEdad(55), "55 o más");
  });
  test("sin fecha y edades imposibles para un socio", () => {
    assert.equal(rangoDeEdad(null), "Sin fecha");
    assert.equal(rangoDeEdad(0), "Fecha inválida");
    assert.equal(rangoDeEdad(9), "Fecha inválida");
    assert.equal(rangoDeEdad(-1), "Fecha inválida");
    assert.equal(rangoDeEdad(101), "Fecha inválida");
    assert.equal(rangoDeEdad(10), "Menos de 18");
  });
});

describe("sexoNormalizado", () => {
  test("m/f en cualquier caso; lo demás sin dato", () => {
    assert.equal(sexoNormalizado("f"), "F");
    assert.equal(sexoNormalizado("M"), "M");
    assert.equal(sexoNormalizado(" m "), "M");
    assert.equal(sexoNormalizado(""), "sinDato");
    assert.equal(sexoNormalizado(null), "sinDato");
    assert.equal(sexoNormalizado("x"), "sinDato");
  });
});

describe("armarPerfil", () => {
  const socio = (id, sexo, nac, planes = ["MUSCULACION"], o = {}) => ({
    clienteId: id,
    nombre: o.nombre || `Socio ${id}`,
    telefono: o.telefono || "",
    ci: o.ci || "",
    sexo,
    fechaNacimiento: nac,
    planes,
  });
  const socios = [
    socio(1, "f", "2000-01-01"), // 26 → 25 a 34
    socio(2, "m", "1990-01-01"), // 36 → 35 a 44
    socio(3, "f", "2005-05-05", ["COMBO", "MUSCULACION"]), // 21 → 18 a 24
    socio(4, "", "1900-01-01"), // sin sexo, sin fecha
    socio(5, "m", "2026-03-01", ["DIARIO"], { nombre: "Ana", telefono: "0981", ci: "1234567" }), // inválida
  ];
  const r = () => armarPerfil({ socios, fechaCorte: "2026-11-30" });

  test("total y por sexo", () => {
    assert.equal(r().total, 5);
    assert.deepEqual(r().porSexo, { F: 2, M: 2, sinDato: 1 });
  });

  test("por rango de edad y sexo, con todos los rangos en orden fijo", () => {
    const p = r().porEdad;
    assert.deepEqual(p.map((x) => x.rango), RANGOS);
    const fila = (rango) => p.find((x) => x.rango === rango);
    assert.deepEqual(fila("25 a 34"), { rango: "25 a 34", F: 1, M: 0, sinDato: 0, total: 1 });
    assert.deepEqual(fila("18 a 24"), { rango: "18 a 24", F: 1, M: 0, sinDato: 0, total: 1 });
    assert.deepEqual(fila("Sin fecha"), { rango: "Sin fecha", F: 0, M: 0, sinDato: 1, total: 1 });
    assert.deepEqual(fila("Fecha inválida"), { rango: "Fecha inválida", F: 0, M: 1, sinDato: 0, total: 1 });
    assert.equal(fila("55 o más").total, 0);
  });

  test("edad promedio sólo con edades válidas", () => {
    // 26, 36, 21 → 27,7
    assert.equal(r().edadPromedio, 27.7);
  });

  test("por plan: cada socio cuenta una vez en cada plan que tiene", () => {
    assert.deepEqual(r().porPlan, [
      { plan: "MUSCULACION", F: 2, M: 1, sinDato: 1, total: 4 },
      { plan: "COMBO", F: 1, M: 0, sinDato: 0, total: 1 },
      { plan: "DIARIO", F: 0, M: 1, sinDato: 0, total: 1 },
    ]);
  });

  test("socios con datos a corregir y qué les falta", () => {
    assert.deepEqual(
      r().aCorregir.map((x) => [x.clienteId, x.problemas]),
      [
        [5, ["fecha de nacimiento inválida (01/03/2026)"]],
        [4, ["sin sexo", "sin fecha de nacimiento"]],
      ]
    );
    assert.equal(r().aCorregir[0].telefono, "0981");
    // La cédula distingue a dos socios con el mismo nombre al buscarlos.
    assert.equal(r().aCorregir[0].ci, "1234567");
    assert.equal(r().aCorregir[1].ci, "");
    assert.equal(r().conDatosCompletos, 3);
  });

  test("sin socios", () => {
    const v = armarPerfil({ socios: [], fechaCorte: "2026-11-30" });
    assert.equal(v.total, 0);
    assert.equal(v.edadPromedio, null);
    assert.deepEqual(v.porPlan, []);
    assert.equal(v.porEdad.length, RANGOS.length);
  });
});
