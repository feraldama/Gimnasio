// Ranking de asistencia (Reportes → Gimnasio → Ranking de asistencia).
//
// El reporte del front lee `diasDistintos`, `primeraFecha` y `ultimaFecha`.
// En Postgres un alias sin comillas vuelve en minúscula (`ultimafecha`), así
// que el front recibía `undefined` y el PDF fallaba con "Cannot read
// properties of undefined (reading 'getDate')". Este test fija los nombres
// que devuelve el modelo.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

// Fechas sin asistencias reales, para que el ranking del rango sólo traiga
// al cliente del test.
const DESDE = "2001-01-01";
const HASTA = "2001-01-31";

describe(
  "asistencia: ranking por cliente",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, Asistencia, clienteId;

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    before(async () => {
      db = require("../../config/db");
      Asistencia = require("../../models/asistencia.model");
      const cli = await q(
        `INSERT INTO clientes (ClienteRUC, ClienteNombre, ClienteApellido, ClienteTipo)
         VALUES ('', 'TEST-RANKING', 'AUTOMATIZADO', 'MI')`
      );
      clienteId = cli.insertId;
      for (const fecha of ["2001-01-05", "2001-01-09"]) {
        await q(
          `INSERT INTO asistencia (ClienteId, AsistenciaFecha, AsistenciaHoraEntrada)
           VALUES (?, ?, NOW())`,
          [clienteId, fecha]
        );
      }
    });

    after(async () => {
      if (!db) return;
      try {
        if (clienteId) {
          await q("DELETE FROM asistencia WHERE ClienteId = ?", [clienteId]);
          await q("DELETE FROM clientes WHERE ClienteId = ?", [clienteId]);
        }
      } finally {
        await db.end();
      }
    });

    test("devuelve los campos con el nombre que usa el reporte", async () => {
      const filas = await Asistencia.ranking(DESDE, HASTA, 50);
      const fila = filas.find((f) => f.ClienteId === clienteId);
      assert.ok(fila, "el cliente del test tiene que aparecer en el ranking");
      assert.equal(fila.ClienteNombre, "TEST-RANKING");
      assert.equal(Number(fila.cantidad), 2);
      assert.equal(Number(fila.diasDistintos), 2);
      // El adaptador devuelve las fechas como texto AAAA-MM-DD; el front las
      // formatea con formatDateDDMMYYYY.
      assert.equal(fila.primeraFecha, "2001-01-05");
      assert.equal(fila.ultimaFecha, "2001-01-09");
    });
  }
);
