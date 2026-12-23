// Historial de cuentas cerradas. Correr con: pnpm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { diaLocal, resumenCerradas, partesPago, sumarPagos, montoCerrada } from "../src/utils/cuentasAbiertasHistorial.ts";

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

// ---- Cuentas abiertas de días anteriores ("reclamarles al día siguiente") ----
import { antiguedad, ordenarPorAntiguedad, resumenDiasAnteriores } from "../src/utils/cuentasAbiertasHistorial.ts";

const hoy = new Date(2026, 11, 16, 10, 0);
const iso = (d: Date) => d.toISOString();

test("antigüedad: días calendario desde que se abrió, con su texto", () => {
  assert.deepEqual(antiguedad(iso(new Date(2026, 11, 16, 0, 5)), hoy), { dias: 0, texto: null });
  // Abierta anoche a las 23:50: ya es de ayer aunque hayan pasado 10 horas.
  assert.deepEqual(antiguedad(iso(new Date(2026, 11, 15, 23, 50)), hoy), { dias: 1, texto: "Abierta ayer" });
  assert.deepEqual(antiguedad(iso(new Date(2026, 11, 13, 12, 0)), hoy), { dias: 3, texto: "Abierta hace 3 días" });
  assert.deepEqual(antiguedad("no es fecha", hoy), { dias: 0, texto: null });
});

const cta = (id: number, fecha: Date, total: number) => ({ CuentaAbiertaId: id, CuentaAbiertaFecha: iso(fecha), total });

test("las de días anteriores van primero (la más vieja arriba); las de hoy, en el orden de siempre", () => {
  const lista = [
    cta(10, new Date(2026, 11, 16, 9), 1),
    cta(4, new Date(2026, 11, 15, 20), 1),
    cta(11, new Date(2026, 11, 16, 9, 30), 1),
    cta(2, new Date(2026, 11, 12, 18), 1),
    cta(5, new Date(2026, 11, 15, 21), 1),
  ];
  assert.deepEqual(ordenarPorAntiguedad(lista, hoy).map((c) => c.CuentaAbiertaId), [2, 4, 5, 10, 11]);
  assert.deepEqual(lista.map((c) => c.CuentaAbiertaId), [10, 4, 11, 2, 5], "no cambia la lista original");
});

test("resumen de las de días anteriores: cantidad y total", () => {
  assert.deepEqual(
    resumenDiasAnteriores([cta(1, new Date(2026, 11, 14), 30000), cta(2, new Date(2026, 11, 15), "8000" as unknown as number), cta(3, new Date(2026, 11, 16), 99)], hoy),
    { cantidad: 2, total: 38000 },
  );
  assert.deepEqual(resumenDiasAnteriores([cta(3, new Date(2026, 11, 16), 99)], hoy), { cantidad: 0, total: 0 });
});

test("partesPago: sólo las formas usadas, en orden fijo; sin pagos, nada", () => {
  const pagos = { efectivo: 10000, pos: 0, voucher: 0, transferencia: 88000, credito: 0 };
  assert.deepEqual(partesPago(pagos), [
    { forma: "Efectivo", monto: 10000 },
    { forma: "Transferencia", monto: 88000 },
  ]);
  assert.deepEqual(partesPago({ efectivo: 0, pos: 2000, voucher: 1000, transferencia: 0, credito: 12000 }), [
    { forma: "POS", monto: 2000 },
    { forma: "Voucher", monto: 1000 },
    { forma: "A su cuenta", monto: 12000 },
  ]);
  assert.deepEqual(partesPago(null), []);
  assert.deepEqual(partesPago(undefined), []);
});

test("sumarPagos: total del día por forma de pago, sin las anuladas", () => {
  const cuentas = [
    { pagos: { efectivo: 10000, pos: 0, voucher: 0, transferencia: 88000, credito: 0 } },
    { pagos: { efectivo: 5000, pos: 0, voucher: 0, transferencia: 0, credito: 15000 } },
    { pagos: null },
    {},
  ];
  assert.deepEqual(sumarPagos(cuentas), { efectivo: 15000, pos: 0, voucher: 0, transferencia: 88000, credito: 15000 });
});

test("cerradas: cuenta lo cobrado (la venta), no lo anotado; las anuladas, lo anotado", () => {
  const cuentas = [
    { CuentaAbiertaEstado: "C", total: 28000, cobrado: 20000 },
    { CuentaAbiertaEstado: "C", total: 16000, cobrado: 15000 },
    { CuentaAbiertaEstado: "R", total: 30000, cobrado: 30000 },
    { CuentaAbiertaEstado: "X", total: 8000, cobrado: null },
  ];
  assert.deepEqual(resumenCerradas(cuentas), {
    cobradas: { cantidad: 2, total: 35000 },
    credito: { cantidad: 1, total: 30000 },
    anuladas: { cantidad: 1, total: 8000 },
  });
  assert.equal(montoCerrada(cuentas[0]), 20000);
  assert.equal(montoCerrada(cuentas[3]), 8000);
  assert.equal(montoCerrada({ CuentaAbiertaEstado: "C", total: 5000 }), 5000, "sin cobrado (API vieja): lo anotado");
});

// ---- Cerradas por turno de caja ----
import { textoTurno, totalTurno, turnoInicial } from "../src/utils/cuentasAbiertasHistorial.ts";

const turno = (id: number, propio: boolean, cierre: string | null = null, cantidad = 0) => ({
  id, propio, cierre, cantidad, caja: "CAJA VENDEDOR", usuario: "Seba", apertura: "2026-12-19T18:16:37",
});

test("turno inicial: el último propio con cuentas (recién reabierta la caja, el nuevo está vacío)", () => {
  assert.equal(turnoInicial([turno(9, true), turno(8, true, "2026-12-20T12:32:50", 36)]), 8);
  assert.equal(turnoInicial([turno(9, false, null, 5), turno(8, true)]), 8, "los propios primero, aunque estén vacíos");
  assert.equal(turnoInicial([turno(9, false), turno(7, false, null, 2)]), 7);
});

test("total del turno: cuentas más ventas directas", () => {
  const pagos = (o: object) => ({ efectivo: 0, pos: 0, voucher: 0, transferencia: 0, credito: 0, ...o });
  const r = totalTurno(
    [
      { CuentaAbiertaEstado: "C", total: 28000, cobrado: 20000, pagos: pagos({ efectivo: 20000 }) },
      { CuentaAbiertaEstado: "R", total: 10000, cobrado: 10000, pagos: pagos({ credito: 10000 }) },
      { CuentaAbiertaEstado: "X", total: 99000, cobrado: null, pagos: null },
    ],
    { cantidad: 2, total: 40000, pagos: pagos({ efectivo: 15000, transferencia: 25000 }) },
  );
  assert.deepEqual(r, { total: 70000, pagos: pagos({ efectivo: 35000, transferencia: 25000, credito: 10000 }) });
});

test("turno inicial: el último propio; si no hay, el último del local", () => {
  assert.equal(turnoInicial([turno(9, false), turno(8, true), turno(7, true)]), 8);
  assert.equal(turnoInicial([turno(9, false), turno(7, false)]), 9);
  assert.equal(turnoInicial([]), null);
});

test("texto del turno: cruza la medianoche con las dos fechas; el mismo día, una sola", () => {
  assert.equal(textoTurno(turno(1, true, "2026-12-20T12:32:50", 36)), "19/12 18:16 a 20/12 12:32 · Seba · 36 cuentas");
  assert.equal(textoTurno(turno(1, true, "2026-12-19T23:54:00", 1)), "19/12 18:16 a 23:54 · Seba · 1 cuenta");
  assert.equal(textoTurno(turno(1, true)), "19/12 18:16, sin cerrar · Seba · 0 cuentas");
});
