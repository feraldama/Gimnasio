// Historial de cambios de estado hechos a mano (suscripciones y reservas de
// cancha): qué cambio cuenta como cancelación, eliminación o reactivación, y
// cómo se describe en "Control de caja por usuario". Qué camino registra cada
// cambio se prueba contra la base en test/integration/cambioEstado.test.js.
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  ELIMINADA,
  debeRegistrar,
  clasificarCambio,
  descripcionCambio,
  detalleCambio,
} = require("../utils/cambioEstado");

describe("clasificarCambio", () => {
  test("pasar a cancelada es una cancelación", () => {
    assert.equal(clasificarCambio({ entidad: "SUSCRIPCION", antes: "A", despues: "C" }), "CANCELACION");
    assert.equal(clasificarCambio({ entidad: "RESERVA", antes: "R", despues: "X" }), "CANCELACION");
  });

  test("borrar es una eliminación, cualquiera sea el estado que tenía", () => {
    assert.equal(clasificarCambio({ entidad: "SUSCRIPCION", antes: "A", despues: ELIMINADA }), "ELIMINACION");
    assert.equal(clasificarCambio({ entidad: "RESERVA", antes: "X", despues: ELIMINADA }), "ELIMINACION");
  });

  test("salir de cancelada es una reactivación", () => {
    assert.equal(clasificarCambio({ entidad: "SUSCRIPCION", antes: "C", despues: "A" }), "REACTIVACION");
    assert.equal(clasificarCambio({ entidad: "RESERVA", antes: "X", despues: "P" }), "REACTIVACION");
  });

  test("los demás cambios no son de control (suspender, vencer, cobrar)", () => {
    assert.equal(clasificarCambio({ entidad: "SUSCRIPCION", antes: "A", despues: "S" }), null);
    assert.equal(clasificarCambio({ entidad: "SUSCRIPCION", antes: "A", despues: "V" }), null);
    assert.equal(clasificarCambio({ entidad: "RESERVA", antes: "R", despues: "P" }), null);
  });
});

describe("descripcionCambio y detalleCambio", () => {
  test("cancelación de suscripción con cliente, plan y período", () => {
    const c = {
      entidad: "SUSCRIPCION",
      entidadId: 12,
      antes: "A",
      despues: "C",
      datos: { cliente: "ANA LOPEZ", plan: "MUSCULACION", inicio: "2026-11-01", fin: "2026-11-30" },
    };
    assert.equal(descripcionCambio(c), "Cancelación suscripción #12");
    assert.equal(detalleCambio(c), "ANA LOPEZ · MUSCULACION · 01/11/2026 a 30/11/2026");
  });

  test("eliminación y reactivación de reserva, con cancha y horario", () => {
    const datos = {
      cliente: "JUAN",
      cancha: "Cancha 1",
      fecha: "2026-12-05",
      horaInicio: "2026-12-05 18:00:00",
      horaFin: "2026-12-05 19:00:00",
      monto: 150000,
    };
    assert.equal(
      descripcionCambio({ entidad: "RESERVA", entidadId: 5, antes: "R", despues: ELIMINADA, datos }),
      "Eliminación reserva #5"
    );
    assert.equal(
      descripcionCambio({ entidad: "RESERVA", entidadId: 5, antes: "X", despues: "P", datos }),
      "Reactivación reserva #5 (a pagada)"
    );
    assert.equal(
      detalleCambio({ entidad: "RESERVA", entidadId: 5, datos }),
      "JUAN · Cancha 1 · 05/12/2026 18:00 a 19:00"
    );
  });

  test("sin datos guardados no rompe", () => {
    assert.equal(detalleCambio({ entidad: "RESERVA", entidadId: 5, datos: null }), "");
  });
});

describe("debeRegistrar", () => {
  test("suscripciones: sólo cancelar, suspender, eliminar y salir de esos estados", () => {
    const r = (antes, despues) => debeRegistrar({ entidad: "SUSCRIPCION", antes, despues });
    assert.equal(r("A", "C"), true);
    assert.equal(r("A", "S"), true);
    assert.equal(r("C", "A"), true);
    assert.equal(r("S", "V"), true);
    assert.equal(r("A", ELIMINADA), true);
    // Vigencia por fechas: ruido, no se guarda.
    assert.equal(r("A", "V"), false);
    assert.equal(r("V", "A"), false);
    assert.equal(r("F", "A"), false);
  });

  test("reservas: todo cambio a mano (marcar pagada sin cobro también importa)", () => {
    const r = (antes, despues) => debeRegistrar({ entidad: "RESERVA", antes, despues });
    assert.equal(r("R", "X"), true);
    assert.equal(r("R", "P"), true);
    assert.equal(r("P", "R"), true);
    assert.equal(r("X", ELIMINADA), true);
  });

  test("sin cambio no se registra", () => {
    assert.equal(debeRegistrar({ entidad: "SUSCRIPCION", antes: "C", despues: "C" }), false);
    assert.equal(debeRegistrar({ entidad: "RESERVA", antes: "R", despues: "R" }), false);
  });
});
