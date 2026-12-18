import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveTitle } from "../src/utils/titulosPestana.ts";

// Ya pasó varias veces: una pantalla nueva sin título y la pestaña dice
// "Página no encontrada". Cada ruta de App.tsx tiene que tener el suyo.
test("cada ruta de App.tsx tiene título de pestaña", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const rutas = [...app.matchAll(/path="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((r) => r !== "*" && r !== "/")
    .map((r) => r.replace(/:[^/]+/g, "1"));
  assert.ok(rutas.includes("/cuentas-abiertas"));
  const sinTitulo = rutas.filter((r) => resolveTitle(r) === "Página no encontrada");
  assert.deepEqual(sinTitulo, []);
  assert.equal(resolveTitle("/cuentas-abiertas"), "Cuentas abiertas");
  assert.equal(resolveTitle("/no-existe"), "Página no encontrada");
});
