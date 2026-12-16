// Reglas puras de Cuentas abiertas. Correr con: pnpm test (node --test; Node 22.18+ ejecuta TypeScript sin compilar).
import { test } from "node:test";
import assert from "node:assert/strict";
import { coincide, separarCantidad, decidirCuenta, buscarProductos } from "../src/utils/cuentasAbiertasBusqueda.ts";

const productos = ["AGUA MINERAL 960ML", "COCA COLA 500ML", "KENT CONVERTIBLE 20", "MUNICH ULTRA 600ML", "CANCHA", "COCA COLA 350ML", "MUNICH ORIGINAL 3/4", "AGUA 330ML"];

test("coincide: todas las palabras, sin acentos ni mayúsculas, en cualquier orden", () => {
  assert.ok(coincide("munich 600", "MUNICH ULTRA 600ML"));
  assert.ok(coincide("ultra MUNICH", "MUNICH ULTRA 600ML"));
  assert.ok(coincide("canchá", "CANCHA"));
  assert.ok(!coincide("munich coca", "MUNICH ULTRA 600ML"));
  assert.ok(coincide("", "CANCHA"));
});

test("separarCantidad: cantidad adelante o atrás, con o sin x", () => {
  for (const t of ["3 agua", "agua 3", "3x agua", "3 x agua", "agua x3", "agua x 3", "3*agua", "agua *3", "  3   agua  "])
    assert.deepEqual(separarCantidad(t, productos), { cantidad: 3, termino: "agua" }, t);
  assert.deepEqual(separarCantidad("12 munich ultra", productos), { cantidad: 12, termino: "munich ultra" });
});

test("separarCantidad: número adelante siempre es cantidad; atrás, si no es un número del nombre", () => {
  assert.deepEqual(separarCantidad("3 coca", productos), { cantidad: 3, termino: "coca" });
  assert.deepEqual(separarCantidad("3 munich", productos), { cantidad: 3, termino: "munich" });
  assert.deepEqual(separarCantidad("coca 3", productos), { cantidad: 3, termino: "coca" });
  assert.deepEqual(separarCantidad("munich 3", productos), { cantidad: null, termino: "munich 3" });
});

test("separarCantidad: sin número, o el número es parte del nombre", () => {
  assert.deepEqual(separarCantidad("agua", productos), { cantidad: null, termino: "agua" });
  assert.deepEqual(separarCantidad("kent 20", productos), { cantidad: null, termino: "kent 20" });
  assert.deepEqual(separarCantidad("coca 500", productos), { cantidad: null, termino: "coca 500" });
  // 3 cifras o 0 no son cantidad
  assert.deepEqual(separarCantidad("agua 960", productos), { cantidad: null, termino: "agua 960" });
  assert.deepEqual(separarCantidad("0 agua", productos), { cantidad: null, termino: "0 agua" });
});

test("separarCantidad: sólo un número es la cantidad para el próximo botón", () => {
  assert.deepEqual(separarCantidad("4", productos), { cantidad: 4, termino: "" });
  assert.deepEqual(separarCantidad("", productos), { cantidad: null, termino: "" });
});

const cuentas = [
  { CuentaAbiertaId: 1, CuentaAbiertaNombre: "Nino", cliente_nombre: null },
  { CuentaAbiertaId: 2, CuentaAbiertaNombre: "Nino Padel", cliente_nombre: null },
  { CuentaAbiertaId: 3, CuentaAbiertaNombre: "Gary", cliente_nombre: "GARCIA JUAN" },
  { CuentaAbiertaId: 4, CuentaAbiertaNombre: "Tito", cliente_nombre: null },
  { CuentaAbiertaId: 5, CuentaAbiertaNombre: "Tito", cliente_nombre: null },
];

test("decidirCuenta: nombre exacto gana aunque haya otras parecidas", () => {
  const d = decidirCuenta("nino", cuentas);
  assert.equal(d.tipo, "existente");
  assert.equal(d.tipo === "existente" && d.cuenta.CuentaAbiertaId, 1);
});

test("decidirCuenta: una sola coincidencia (también por cliente) es esa", () => {
  const d = decidirCuenta("juan", cuentas);
  assert.equal(d.tipo === "existente" && d.cuenta.CuentaAbiertaId, 3);
  assert.equal(decidirCuenta("padel", cuentas).tipo, "existente");
});

test("decidirCuenta: un nombre nuevo que está dentro de otro no entra a esa cuenta", () => {
  const abiertas = [
    { CuentaAbiertaId: 7, CuentaAbiertaNombre: "Mariana", cliente_nombre: null },
    { CuentaAbiertaId: 8, CuentaAbiertaNombre: "Pepe", cliente_nombre: "LUCIANA GOMEZ" },
  ];
  assert.deepEqual(decidirCuenta("Ana", abiertas), { tipo: "nueva", nombre: "Ana" });
  assert.deepEqual(decidirCuenta("ciana", abiertas), { tipo: "nueva", nombre: "ciana" });
  // El principio de una palabra sí: "mari" es Mariana, "gom" el cliente de Pepe.
  assert.equal(decidirCuenta("mari", abiertas).tipo === "existente" && 7, 7);
  const g = decidirCuenta("gom", abiertas);
  assert.equal(g.tipo === "existente" && g.cuenta.CuentaAbiertaId, 8);
});

test("decidirCuenta: sin coincidencias propone abrirla; varias o nombre repetido, elegir", () => {
  assert.deepEqual(decidirCuenta("  Oscar ", cuentas), { tipo: "nueva", nombre: "Oscar" });
  assert.deepEqual(decidirCuenta("tito", cuentas), { tipo: "varias", cantidad: 2 });
  assert.deepEqual(decidirCuenta("ni", cuentas), { tipo: "varias", cantidad: 2 });
  assert.deepEqual(decidirCuenta("   ", cuentas), { tipo: "vacia" });
});

test("buscarProductos: primero los que empiezan con lo buscado, después palabra, después dentro", () => {
  const ps = [
    { ProductoId: 1, ProductoNombre: "AGUA TONICA SCHWEPPES" },
    { ProductoId: 2, ProductoNombre: "BEBIDA POWERADE AZUL" },
    { ProductoId: 3, ProductoNombre: "SUPERPOWER BAR" },
    { ProductoId: 4, ProductoNombre: "POWERADE MANZANA" },
  ];
  assert.deepEqual(buscarProductos("power", ps).map((p) => p.ProductoId), [4, 2, 3]);
  assert.deepEqual(buscarProductos("", ps), []);
});

test("buscarProductos: a igual coincidencia, primero los más usados; respeta el máximo y el código", () => {
  const ps = [
    { ProductoId: 1, ProductoNombre: "POWERADE ROJO" },
    { ProductoId: 2, ProductoNombre: "POWERADE AZUL" },
    { ProductoId: 3, ProductoNombre: "POWERADE AMARILLO" },
    { ProductoId: 4, ProductoNombre: "GRIP", ProductoCodigo: "77123" },
  ];
  assert.deepEqual(buscarProductos("powerade", ps, { primero: [2] }).map((p) => p.ProductoId), [2, 1, 3]);
  assert.deepEqual(buscarProductos("powerade", ps, { max: 2 }).map((p) => p.ProductoId), [1, 2]);
  assert.deepEqual(buscarProductos("7712", ps).map((p) => p.ProductoId), [4]);
});
