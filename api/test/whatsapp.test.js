// Número de WhatsApp (formato internacional para wa.me) a partir del
// teléfono cargado en el cliente. En la base hay celulares de 9 dígitos sin
// el 0 (981123456) y de 10 con el 0 (0981123456).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { numeroWhatsApp } = require("../utils/whatsapp");

test("celular de 9 dígitos sin el 0: le agrega 595", () => {
  assert.equal(numeroWhatsApp("981123456"), "595981123456");
});

test("celular de 10 dígitos con el 0: saca el 0 y agrega 595", () => {
  assert.equal(numeroWhatsApp("0981123456"), "595981123456");
});

test("espacios, guiones y paréntesis no cuentan", () => {
  assert.equal(numeroWhatsApp("(0981) 123-456"), "595981123456");
});

test("ya en formato internacional, con o sin +", () => {
  assert.equal(numeroWhatsApp("+595 981 123456"), "595981123456");
  assert.equal(numeroWhatsApp("595981123456"), "595981123456");
});

test("línea baja, número corto o vacío: null (no es un celular)", () => {
  for (const t of ["021123456", "0211234567", "123456", "", null, "98112345"]) {
    assert.equal(numeroWhatsApp(t), null, String(t));
  }
});
