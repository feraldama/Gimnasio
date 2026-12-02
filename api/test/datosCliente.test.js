// Validación de sexo y fecha de nacimiento del cliente: la misma regla que
// usa el reporte "Perfil de los socios" para marcar datos a corregir.
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  SIN_FECHA_NACIMIENTO,
  normalizarSexo,
  normalizarNacimiento,
  datosDeSocio,
} = require("../utils/datosCliente");

const HOY = "2026-12-02";

describe("normalizarSexo", () => {
  test("F o M en cualquier caja se guardan en minúscula, como el import", () => {
    assert.deepEqual(
      ["F", "m", " f ", "M"].map((s) => normalizarSexo(s).valor),
      ["f", "m", "f", "m"]
    );
  });

  test("vacío es sin dato", () => {
    assert.deepEqual(normalizarSexo(""), { valor: "" });
    assert.deepEqual(normalizarSexo(null), { valor: "" });
  });

  test("otro valor es error", () => {
    assert.deepEqual(normalizarSexo("X"), {
      error: "El sexo tiene que ser F (femenino) o M (masculino).",
    });
  });
});

describe("normalizarNacimiento", () => {
  test("fecha válida pasa igual", () => {
    assert.deepEqual(normalizarNacimiento("1990-05-17", HOY), { valor: "1990-05-17" });
  });

  test("vacío es sin fecha (1900-01-01, la columna no admite NULL)", () => {
    assert.equal(SIN_FECHA_NACIMIENTO, "1900-01-01");
    for (const v of ["", null, "  "]) {
      assert.deepEqual(normalizarNacimiento(v, HOY), { valor: "1900-01-01" });
    }
  });

  test("1900-01-01 (el 'sin fecha' de la base) sigue siendo sin fecha", () => {
    assert.deepEqual(normalizarNacimiento("1900-01-01", HOY), { valor: "1900-01-01" });
  });

  test("edad fuera de 10 a 100 años es error (fecha de carga, año mal tipeado)", () => {
    const error =
      "La fecha de nacimiento no es válida: la edad tiene que estar entre 10 y 100 años.";
    assert.deepEqual(normalizarNacimiento("2026-01-12", HOY), { error });
    assert.deepEqual(normalizarNacimiento("1920-01-01", HOY), { error });
  });

  test("bordes: 10 y 100 años cumplidos entran", () => {
    assert.deepEqual(normalizarNacimiento("2016-12-02", HOY), { valor: "2016-12-02" });
    assert.deepEqual(normalizarNacimiento("1926-12-02", HOY), { valor: "1926-12-02" });
    assert.ok(normalizarNacimiento("2016-12-03", HOY).error); // 9 años
    assert.ok(normalizarNacimiento("1925-12-02", HOY).error); // 101 años
  });

  test("formato o día imposible es error", () => {
    const error = "La fecha de nacimiento no es una fecha (AAAA-MM-DD).";
    assert.deepEqual(normalizarNacimiento("17/05/1990", HOY), { error });
    assert.deepEqual(normalizarNacimiento("1990-02-30", HOY), { error });
  });
});

describe("datosDeSocio", () => {
  test("toma sólo los campos que vinieron", () => {
    assert.deepEqual(datosDeSocio({ ClienteNombre: "X" }, HOY), { datos: {} });
    assert.deepEqual(datosDeSocio({ ClienteSexo: "F" }, HOY), {
      datos: { ClienteSexo: "f" },
    });
  });

  test("con ambos campos", () => {
    assert.deepEqual(
      datosDeSocio({ ClienteSexo: "m", ClienteFechaNacimiento: "1990-05-17" }, HOY),
      { datos: { ClienteSexo: "m", ClienteFechaNacimiento: "1990-05-17" } }
    );
  });

  test("una fecha igual a la guardada no se valida (dato viejo que no se tocó)", () => {
    assert.deepEqual(
      datosDeSocio({ ClienteFechaNacimiento: "2026-01-12" }, HOY, {
        ClienteFechaNacimiento: "2026-01-12",
      }),
      { datos: {} }
    );
    // Si cambió, sí.
    assert.ok(
      datosDeSocio({ ClienteFechaNacimiento: "2026-01-13" }, HOY, {
        ClienteFechaNacimiento: "2026-01-12",
      }).error
    );
  });

  test("devuelve el primer error", () => {
    assert.deepEqual(
      datosDeSocio({ ClienteSexo: "M", ClienteFechaNacimiento: "2026-01-12" }, HOY),
      {
        error:
          "La fecha de nacimiento no es válida: la edad tiene que estar entre 10 y 100 años.",
      }
    );
  });
});
