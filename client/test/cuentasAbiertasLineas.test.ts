// Reglas puras de Cuentas abiertas. Correr con: pnpm test (node --test; Node 22.18+ ejecuta TypeScript sin compilar).
import { test } from "node:test";
import assert from "node:assert/strict";
import { agruparLineas } from "../src/utils/cuentasAbiertasLineas.ts";

const it = (id: number, prod: number, nombre: string, cant: number, precio: number, anulado: "S" | "N" = "N") => ({
  CuentaAbiertaItemId: id, ProductoId: prod, ProductoNombre: nombre,
  CuentaAbiertaItemCantidad: cant, CuentaAbiertaItemPrecio: precio, CuentaAbiertaItemAnulado: anulado,
});

test("suma el mismo producto al mismo precio, en el orden en que se anotó", () => {
  const g = agruparLineas([
    it(10, 7, "MUNICH", 1, 8000),
    it(11, 1, "CANCHA", 1, 30000),
    it(12, 7, "MUNICH", 3, 8000),
    it(13, 1, "CANCHA", 1, 50000),
    it(14, 1, "CANCHA", 1, "30000" as unknown as number),
  ]);
  assert.deepEqual(g.map((l) => [l.productoId, l.nombre, l.cantidad, l.precio, l.total, l.itemIds]), [
    [7, "MUNICH", 4, 8000, 32000, [10, 12]],
    [1, "CANCHA", 2, 30000, 60000, [11, 14]],
    [1, "CANCHA", 1, 50000, 50000, [13]],
  ]);
});

test("lo último anotado del grupo es lo que se quita primero; no cuenta lo quitado", () => {
  const g = agruparLineas([it(10, 7, "MUNICH", 1, 8000), it(12, 7, "MUNICH", 3, 8000), it(15, 7, "MUNICH", 2, 8000, "S")]);
  assert.equal(g.length, 1);
  assert.equal(g[0].cantidad, 4);
  assert.equal(g[0].ultimo.CuentaAbiertaItemId, 12);
  assert.deepEqual(agruparLineas([]), []);
});
