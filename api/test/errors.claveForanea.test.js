// Borrar algo que otros registros usan: PostgreSQL responde con el código
// 23503. Los controladores preguntaban por el texto en inglés de MySQL
// ("a foreign key constraint fails"), que Postgres nunca manda (y en esta
// base viene en castellano), así que respondían "Error interno".
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { esClaveForaneaEnUso } = require("../utils/errors");

test("el código 23503 de Postgres es una clave foránea en uso", () => {
  assert.equal(
    esClaveForaneaEnUso({ code: "23503", message: "update o delete en «suscripcion» viola la llave foránea «ipago1»" }),
    true
  );
});

test("el mensaje viejo de MySQL también, por si algún camino lo arma a mano", () => {
  assert.equal(esClaveForaneaEnUso(new Error("Cannot delete: a foreign key constraint fails")), true);
});

test("otros errores no", () => {
  assert.equal(esClaveForaneaEnUso({ code: "23505", message: "duplicada" }), false);
  assert.equal(esClaveForaneaEnUso(new Error("timeout")), false);
  assert.equal(esClaveForaneaEnUso(null), false);
});
