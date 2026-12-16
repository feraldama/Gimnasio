// Reglas puras de Cuentas abiertas. Correr con: pnpm test (node --test; Node 22.18+ ejecuta TypeScript sin compilar).
import { test } from "node:test";
import assert from "node:assert/strict";
import { diferenciasCuenta } from "../src/utils/cuentaAbiertaDiferencias.ts";
const anot = [
  { productoId: 1, nombre: "AGUA", cantidad: 2, total: 20000 },
  { productoId: 2, nombre: "CANCHA", cantidad: 1, total: 100000 },
  { productoId: 1, nombre: "AGUA", cantidad: 1, total: 10000 },
];
test("sin cambios (aunque las líneas estén separadas): sin diferencias", () => {
  assert.deepEqual(diferenciasCuenta(anot, [
    { productoId: 2, nombre: "CANCHA", cantidad: 1, total: 100000 },
    { productoId: 1, nombre: "AGUA", cantidad: 3, total: 30000 },
  ]), []);
});
test("quitado, cantidad cambiada, precio cambiado y agregado", () => {
  const d = diferenciasCuenta(anot, [
    { productoId: 1, nombre: "AGUA", cantidad: 2, total: 20000 },
    { productoId: 3, nombre: "GRIP", cantidad: 1, total: 20000 },
  ]);
  assert.deepEqual(d, [
    { productoId: 1, nombre: "AGUA", anotado: { cantidad: 3, total: 30000 }, enCarrito: { cantidad: 2, total: 20000 } },
    { productoId: 2, nombre: "CANCHA", anotado: { cantidad: 1, total: 100000 }, enCarrito: { cantidad: 0, total: 0 } },
    { productoId: 3, nombre: "GRIP", anotado: { cantidad: 0, total: 0 }, enCarrito: { cantidad: 1, total: 20000 } },
  ]);
  const p = diferenciasCuenta([{ productoId: 2, nombre: "CANCHA", cantidad: 1, total: 100000 }],
                              [{ productoId: 2, nombre: "CANCHA", cantidad: 1, total: 80000 }]);
  assert.equal(p.length, 1);
  assert.equal(p[0].enCarrito.total, 80000);
});
