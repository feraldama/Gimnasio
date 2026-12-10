// Turno de un día en que no se abrió la caja (caja-correcciones-winners S3):
// validación del body (utils/turnoPasado.js). El supervisor lo crea en
// Corrección de caja y después carga ahí las ventas y egresos.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validarTurnoPasado } = require("../utils/turnoPasado");

const ctx = {
  hoyISO: "2026-12-07",
  ahora: new Date(2026, 11, 7, 12, 30), // 07/12 12:30 local
  plazoDias: 7,
};
const ok = {
  CajaId: 3,
  fecha: "2026-12-06",
  horaApertura: "08:00",
  horaCierre: "22:30",
  montoApertura: 50000,
  montoCierre: 550000,
};

test("válido: arma fechas locales y montos enteros", () => {
  const r = validarTurnoPasado({ ...ok, CajaId: "3", montoApertura: "50000" }, ctx);
  assert.equal(r.error, undefined);
  assert.equal(r.turno.cajaId, 3);
  assert.equal(r.turno.montoApertura, 50000);
  assert.equal(r.turno.montoCierre, 550000);
  assert.equal(r.turno.aperturaFecha.getTime(), new Date(2026, 11, 6, 8, 0).getTime());
  assert.equal(r.turno.cierreFecha.getTime(), new Date(2026, 11, 6, 22, 30).getTime());
});

test("hoy vale si el cierre ya pasó", () => {
  const r = validarTurnoPasado({ ...ok, fecha: "2026-12-07", horaApertura: "07:00", horaCierre: "11:00" }, ctx);
  assert.equal(r.error, undefined);
});

test("cierre en el futuro: error", () => {
  const r = validarTurnoPasado({ ...ok, fecha: "2026-12-07", horaApertura: "07:00", horaCierre: "13:00" }, ctx);
  assert.match(r.error, /futuro|todavía/i);
  assert.match(validarTurnoPasado({ ...ok, fecha: "2026-12-08" }, ctx).error, /futuro|todavía/i);
});

test("fuera del plazo de corrección: error", () => {
  assert.match(validarTurnoPasado({ ...ok, fecha: "2026-11-29" }, ctx).error, /plazo|días/i);
  assert.equal(validarTurnoPasado({ ...ok, fecha: "2026-11-30" }, ctx).error, undefined);
});

test("fecha u horas inválidas, o cierre antes de la apertura: error", () => {
  for (const extra of [
    { fecha: "2026-13-01" },
    { fecha: "06/12/2026" },
    { horaApertura: "25:00" },
    { horaCierre: "22:5" },
    { horaApertura: "22:30", horaCierre: "08:00" },
    { horaApertura: "10:00", horaCierre: "10:00" },
  ]) {
    assert.ok(validarTurnoPasado({ ...ok, ...extra }, ctx).error, JSON.stringify(extra));
  }
});

test("caja o montos inválidos: error", () => {
  for (const extra of [
    { CajaId: 0 },
    { CajaId: "x" },
    { montoApertura: -1 },
    { montoCierre: "abc" },
    { montoCierre: "" },
    { montoApertura: 10.5 },
  ]) {
    assert.ok(validarTurnoPasado({ ...ok, ...extra }, ctx).error, JSON.stringify(extra));
  }
});
