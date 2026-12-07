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

// ---- Regla mensual: SERVICIO_PAGADO_HASTA (vence el 5, corte el 10 12:00) ----
// Paraguay es UTC-3 fijo: 00:00 local = 03:00Z, 12:00 local = 15:00Z.
const PY = (iso) => new Date(iso + "-03:00");
const MENSUAL = { SERVICIO_PAGADO_HASTA: "2026-12" };

test("mensual: mes pagado o antes del vencimiento del siguiente: ACTIVO", () => {
  for (const t of [
    "2026-12-20T10:00:00", // diciembre pagado
    "2027-01-01T00:00:00",
    "2027-01-05T23:59:00", // día del vencimiento: todavía sin aviso
  ]) {
    const e = estadoServicio(MENSUAL, PY(t));
    assert.equal(e.estado, "ACTIVO", t);
    assert.equal(e.corteEn, null, t);
  }
});

test("mensual: desde el 6 a las 00:00 AVISO con corte el 10 a las 12:00", () => {
  for (const t of ["2027-01-06T00:00:00", "2027-01-10T11:59:00"]) {
    const e = estadoServicio(MENSUAL, PY(t));
    assert.equal(e.estado, "AVISO", t);
    assert.equal(e.corteEn, "2027-01-10T15:00:00.000Z", t);
  }
});

test("mensual: desde el 10 a las 12:00 SUSPENDIDO (y sigue así si pasan meses)", () => {
  for (const t of ["2027-01-10T12:00:00", "2027-01-31T23:00:00", "2027-03-02T09:00:00"]) {
    const e = estadoServicio(MENSUAL, PY(t));
    assert.equal(e.estado, "SUSPENDIDO", t);
    assert.equal(e.corteEn, "2027-01-10T15:00:00.000Z", t);
  }
});

test("mensual: al anotar el pago (avanzar el mes) vuelve a ACTIVO", () => {
  const e = estadoServicio(
    { SERVICIO_PAGADO_HASTA: "2027-01" },
    PY("2027-01-15T10:00:00")
  );
  assert.equal(e.estado, "ACTIVO");
});

test("mensual: diciembre impago pasa al año siguiente sin romperse", () => {
  const e = estadoServicio(
    { SERVICIO_PAGADO_HASTA: "2027-11" },
    PY("2027-12-07T10:00:00")
  );
  assert.equal(e.estado, "AVISO");
  assert.equal(e.corteEn, "2027-12-10T15:00:00.000Z");
  const f = estadoServicio(
    { SERVICIO_PAGADO_HASTA: "2027-12" },
    PY("2028-01-06T10:00:00")
  );
  assert.equal(f.corteEn, "2028-01-10T15:00:00.000Z");
});

test("mensual: días y hora configurables", () => {
  const env = {
    SERVICIO_PAGADO_HASTA: "2026-12",
    SERVICIO_VENCE_DIA: "3",
    SERVICIO_CORTE_DIA: "8",
    SERVICIO_CORTE_HORA: "18:30",
  };
  assert.equal(estadoServicio(env, PY("2027-01-03T20:00:00")).estado, "ACTIVO");
  const e = estadoServicio(env, PY("2027-01-04T00:00:00"));
  assert.equal(e.estado, "AVISO");
  assert.equal(e.corteEn, "2027-01-08T21:30:00.000Z");
});

test("mensual: valor inválido no corta", () => {
  for (const v of ["diciembre", "2026-13", "2026-1x", ""]) {
    const e = estadoServicio({ SERVICIO_PAGADO_HASTA: v }, PY("2027-06-20T10:00:00"));
    assert.equal(e.estado, "ACTIVO", v);
  }
});

test("SERVICIO_CORTE_EN tiene prioridad sobre la regla mensual (prórroga)", () => {
  const env = { ...MENSUAL, SERVICIO_CORTE_EN: "2027-01-15T12:00:00-03:00" };
  const e = estadoServicio(env, PY("2027-01-12T10:00:00"));
  assert.equal(e.estado, "AVISO");
  assert.equal(e.corteEn, "2027-01-15T15:00:00.000Z");
});

test("SERVICIO_CONTACTO se agrega a los mensajes por defecto", () => {
  const env = { ...MENSUAL, SERVICIO_CONTACTO: "0991247762" };
  assert.match(estadoServicio(env, PY("2027-01-07T10:00:00")).mensaje, /0991247762/);
  assert.match(estadoServicio(env, PY("2027-01-11T10:00:00")).mensaje, /0991247762/);
});
