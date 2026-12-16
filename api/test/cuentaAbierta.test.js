// Validaciones de cuentas abiertas (odd/tasks/cuentas-abiertas.md S1, S2, S6).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  validarNombre,
  validarItem,
  validarMotivoAnulacion,
  validarDia,
} = require("../utils/cuentaAbierta");

test("nombre: se recorta y es obligatorio", () => {
  assert.deepEqual(validarNombre("  Nino  "), { nombre: "Nino" });
  assert.ok(validarNombre("   ").error);
  assert.ok(validarNombre(undefined).error);
  assert.ok(validarNombre("x".repeat(61)).error);
  assert.deepEqual(validarNombre("x".repeat(60)), { nombre: "x".repeat(60) });
});

test("item: producto y cantidad enteros positivos, precio opcional", () => {
  assert.deepEqual(validarItem({ ProductoId: 78, Cantidad: 2, Precio: 20000 }), {
    productoId: 78,
    cantidad: 2,
    precio: 20000,
  });
  // Sin precio: se usa el del producto (lo resuelve el modelo).
  assert.deepEqual(validarItem({ ProductoId: "78", Cantidad: "1" }), {
    productoId: 78,
    cantidad: 1,
    precio: null,
  });
  assert.deepEqual(validarItem({ ProductoId: 1, Cantidad: 1, Precio: "" }).precio, null);
  // CANCHA tiene precio 0 en el producto: un 0 explícito es válido.
  assert.equal(validarItem({ ProductoId: 1, Cantidad: 1, Precio: 0 }).precio, 0);
});

test("item: rechaza datos inválidos", () => {
  assert.ok(validarItem({ Cantidad: 1 }).error);
  assert.ok(validarItem({ ProductoId: 0, Cantidad: 1 }).error);
  assert.ok(validarItem({ ProductoId: 5, Cantidad: 0 }).error);
  assert.ok(validarItem({ ProductoId: 5, Cantidad: 1.5 }).error);
  assert.ok(validarItem({ ProductoId: 5, Cantidad: 1000 }).error);
  assert.ok(validarItem({ ProductoId: 5, Cantidad: 1, Precio: -1 }).error);
  assert.ok(validarItem({ ProductoId: 5, Cantidad: 1, Precio: 10.5 }).error);
  assert.ok(validarItem({ ProductoId: 5, Cantidad: 1, Precio: "abc" }).error);
  assert.ok(validarItem(undefined).error);
});

test("motivo de anulación: obligatorio, 3 a 200 caracteres", () => {
  assert.deepEqual(validarMotivoAnulacion("  cargada dos veces "), {
    motivo: "cargada dos veces",
  });
  assert.ok(validarMotivoAnulacion("ab").error);
  assert.ok(validarMotivoAnulacion(null).error);
  assert.ok(validarMotivoAnulacion("x".repeat(201)).error);
});

test("día del historial: AAAA-MM-DD y que exista", () => {
  assert.deepEqual(validarDia("2026-12-16"), { dia: "2026-12-16" });
  assert.deepEqual(validarDia(" 2024-02-29 "), { dia: "2024-02-29" });
  for (const malo of ["2026-13-01", "2026-02-30", "2025-02-29", "16/12/2026", "hoy", "", null, "2026-12-16; DROP"]) {
    assert.ok(validarDia(malo).error, String(malo));
  }
});
