// Pago o ingreso cargado desde el POS ("Pagos" en Ventas) sobre la caja
// abierta del usuario: validación del body (utils/pagoCaja.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validarPagoCaja } = require("../utils/pagoCaja");

const ok = {
  TipoGastoId: 1,
  TipoGastoGrupoId: 11,
  RegistroDiarioCajaDetalle: "Salario de Alex",
  RegistroDiarioCajaMonto: 120000,
};

test("egreso válido: normaliza tipos, monto y detalle", () => {
  const r = validarPagoCaja({ ...ok, TipoGastoId: "1", RegistroDiarioCajaMonto: "120000", RegistroDiarioCajaDetalle: "  Salario de Alex " });
  assert.deepEqual(r, {
    pago: { TipoGastoId: 1, TipoGastoGrupoId: 11, monto: 120000, detalle: "Salario de Alex" },
  });
});

test("ingreso (TipoGastoId 2) también vale", () => {
  assert.equal(validarPagoCaja({ ...ok, TipoGastoId: 2, TipoGastoGrupoId: 3 }).pago.TipoGastoId, 2);
});

test("tipo distinto de egreso/ingreso: error", () => {
  for (const t of [0, 3, "", null, "x"]) {
    assert.match(validarPagoCaja({ ...ok, TipoGastoId: t }).error, /tipo/i, String(t));
  }
});

test("grupo 2 (apertura/cierre) o vacío: error", () => {
  for (const g of [2, 0, "", null, -1, 1.5, 999999]) {
    assert.match(validarPagoCaja({ ...ok, TipoGastoGrupoId: g }).error, /grupo|tipo de gasto/i, String(g));
  }
});

test("monto cero, negativo o no numérico: error", () => {
  for (const m of [0, -5, "", "abc", null]) {
    assert.match(validarPagoCaja({ ...ok, RegistroDiarioCajaMonto: m }).error, /monto/i, String(m));
  }
});

test("detalle demasiado largo: error", () => {
  assert.match(
    validarPagoCaja({ ...ok, RegistroDiarioCajaDetalle: "x".repeat(500) }).error,
    /detalle/i
  );
});
