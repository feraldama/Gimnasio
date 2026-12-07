// Suspensión del servicio por falta de pago (middlewares/servicio.js).
// SERVICIO_CORTE_EN fija el momento del corte: antes se avisa, después se
// bloquea todo menos login y asistencia.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  estadoServicio,
  rutaPermitidaSuspendido,
  crearBloqueoServicio,
} = require("../middlewares/servicio");

const CORTE = "2026-12-08T12:00:00-03:00";
const ANTES = new Date("2026-12-08T14:59:00Z"); // 11:59 en Paraguay
const DESPUES = new Date("2026-12-08T15:00:00Z"); // 12:00 en Paraguay

test("sin SERVICIO_CORTE_EN: activo y sin aviso", () => {
  const e = estadoServicio({}, ANTES);
  assert.equal(e.estado, "ACTIVO");
  assert.equal(e.corteEn, null);
});

test("fecha inválida: no corta (y se avisa en el arranque)", () => {
  const e = estadoServicio({ SERVICIO_CORTE_EN: "mañana" }, DESPUES);
  assert.equal(e.estado, "ACTIVO");
  assert.equal(e.corteEn, null);
});

test("antes del corte: AVISO con la fecha del corte", () => {
  const e = estadoServicio({ SERVICIO_CORTE_EN: CORTE }, ANTES);
  assert.equal(e.estado, "AVISO");
  assert.equal(e.corteEn, "2026-12-08T15:00:00.000Z");
  assert.match(e.mensaje, /deuda/i);
});

test("desde la hora exacta del corte: SUSPENDIDO", () => {
  const e = estadoServicio({ SERVICIO_CORTE_EN: CORTE }, DESPUES);
  assert.equal(e.estado, "SUSPENDIDO");
  assert.match(e.mensaje, /suspendido/i);
});

test("los mensajes se pueden reemplazar por env", () => {
  const env = {
    SERVICIO_CORTE_EN: CORTE,
    SERVICIO_AVISO_MENSAJE: "Pagá",
    SERVICIO_SUSPENDIDO_MENSAJE: "Cortado",
  };
  assert.equal(estadoServicio(env, ANTES).mensaje, "Pagá");
  assert.equal(estadoServicio(env, DESPUES).mensaje, "Cortado");
});

test("suspendido sigue dejando login, asistencia (incluido kiosko) y el estado", () => {
  for (const [m, p] of [
    ["POST", "/api/usuarios/login"],
    ["GET", "/api/asistencia"],
    ["POST", "/api/asistencia"],
    ["POST", "/api/asistencia/kiosko"],
    ["GET", "/api/asistencia/estado/15"],
    ["GET", "/api/servicio/estado"],
    ["GET", "/api/clientes/all"], // buscador de socios de la pantalla Asistencia
    ["OPTIONS", "/api/ventas"],
  ]) {
    assert.equal(rutaPermitidaSuspendido(m, p), true, `${m} ${p}`);
  }
});

test("suspendido bloquea el resto (y no se cuela por prefijos parecidos)", () => {
  for (const [m, p] of [
    ["GET", "/api/usuarios"],
    ["POST", "/api/usuarios/login-x"],
    ["GET", "/api/asistenciaX"],
    ["POST", "/api/pagos"],
    ["GET", "/api/reportes/caja"],
    ["GET", "/api/configuracion"],
    ["GET", "/api/clientes"],
    ["POST", "/api/clientes"],
    ["PUT", "/api/clientes/all"],
  ]) {
    assert.equal(rutaPermitidaSuspendido(m, p), false, `${m} ${p}`);
  }
});

function correr(mw, method, path) {
  let status = 200;
  let body = null;
  let siguio = false;
  const res = {
    status(s) {
      status = s;
      return this;
    },
    json(b) {
      body = b;
      return this;
    },
  };
  mw({ method, path }, res, () => {
    siguio = true;
  });
  return { status, body, siguio };
}

test("middleware: antes del corte deja pasar todo", () => {
  const mw = crearBloqueoServicio({
    env: { SERVICIO_CORTE_EN: CORTE },
    ahora: () => ANTES,
  });
  assert.equal(correr(mw, "POST", "/api/pagos").siguio, true);
});

test("middleware: después del corte responde 402 SERVICIO_SUSPENDIDO", () => {
  const mw = crearBloqueoServicio({
    env: { SERVICIO_CORTE_EN: CORTE },
    ahora: () => DESPUES,
  });
  const r = correr(mw, "POST", "/api/pagos");
  assert.equal(r.siguio, false);
  assert.equal(r.status, 402);
  assert.equal(r.body.success, false);
  assert.equal(r.body.code, "SERVICIO_SUSPENDIDO");
  assert.match(r.body.message, /suspendido/i);
  assert.equal(correr(mw, "POST", "/api/asistencia").siguio, true);
});

test("middleware: lee el env en cada request (sacar la variable reactiva)", () => {
  const env = { SERVICIO_CORTE_EN: CORTE };
  const mw = crearBloqueoServicio({ env, ahora: () => DESPUES });
  assert.equal(correr(mw, "GET", "/api/pagos").status, 402);
  delete env.SERVICIO_CORTE_EN;
  assert.equal(correr(mw, "GET", "/api/pagos").siguio, true);
});
