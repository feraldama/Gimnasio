// Historial de cuentas cerradas. Correr con: pnpm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { diaLocal, resumenCerradas } from "../src/utils/cuentasAbiertasHistorial.ts";

test("resumen del día: cobradas, a crédito y anuladas, con cantidad y total", () => {
  const r = resumenCerradas([
    { CuentaAbiertaEstado: "C", total: 45000 },
    { CuentaAbiertaEstado: "C", total: "8000" as unknown as number },
    { CuentaAbiertaEstado: "R", total: 30000 },
    { CuentaAbiertaEstado: "X", total: 16000 },
    { CuentaAbiertaEstado: "A", total: 99999 },
  ]);
  assert.deepEqual(r, {
    cobradas: { cantidad: 2, total: 53000 },
    credito: { cantidad: 1, total: 30000 },
    anuladas: { cantidad: 1, total: 16000 },
  });
  assert.deepEqual(resumenCerradas([]), {
    cobradas: { cantidad: 0, total: 0 },
    credito: { cantidad: 0, total: 0 },
    anuladas: { cantidad: 0, total: 0 },
  });
});

test("el día es el de la hora local, no el de UTC", () => {
  // 16/12 a las 23:30 en la compu: sigue siendo 16/12 aunque en UTC ya sea 17.
  assert.equal(diaLocal(new Date(2026, 11, 16, 23, 30)), "2026-12-16");
  assert.equal(diaLocal(new Date(2026, 0, 5, 0, 5)), "2026-01-05");
});
