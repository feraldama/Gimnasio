// "Control de caja por usuario" contra la base: qué movimiento cuenta como
// cobro, gasto, anulación o corrección, y la diferencia de cada turno.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/*.test.js
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

// Año en el futuro para no cruzarse con datos reales.
const ANIO = 2094;
const A = "TEST-CC-A";
const B = "TEST-CC-B";

describe(
  "control de caja por usuario",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ctrl;
    let cajaId = null;
    let respuesta;

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    const pedir = (desde, hasta) =>
      new Promise((resolve, reject) => {
        const res = {
          json: resolve,
          status: (code) => ({
            json: (body) =>
              reject(new Error(`respondió ${code}: ${JSON.stringify(body)}`)),
          }),
        };
        Promise.resolve(
          ctrl.cajaControlUsuarios({ query: { fechaDesde: desde, fechaHasta: hasta } }, res)
        ).catch(reject);
      });

    /** Movimiento de caja; devuelve su id. */
    async function mov(usuario, fecha, tipo, grupo, monto, detalle = "TEST-CC", extra = {}) {
      const r = await q(
        `INSERT INTO registrodiariocaja (CajaId, RegistroDiarioCajaFecha, TipoGastoId,
            TipoGastoGrupoId, RegistroDiarioCajaDetalle, RegistroDiarioCajaMonto,
            UsuarioId, EsperadoCierre, DiferenciaCierre)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [cajaId, fecha, tipo, grupo, detalle, monto, usuario,
          extra.esperado ?? null, extra.diferencia ?? null]
      );
      return r.insertId;
    }

    const limpiar = async () => {
      await q("DELETE FROM correccioncaja WHERE UsuarioId IN (?, ?)", [A, B]);
      if (cajaId) {
        await q("DELETE FROM registrodiariocaja WHERE CajaId = ?", [cajaId]);
        await q("DELETE FROM caja WHERE CajaId = ?", [cajaId]);
      }
      await q("DELETE FROM usuario WHERE UsuarioId IN (?, ?)", [A, B]);
    };

    before(async () => {
      db = require("../../config/db");
      ctrl = require("../../controllers/reportes.controller");
      await q("DELETE FROM usuario WHERE UsuarioId IN (?, ?)", [A, B]);
      for (const [id, nombre] of [[A, "Ana"], [B, "Beto"]]) {
        // Inactivos y sin contraseña: no pueden iniciar sesión.
        await q(
          `INSERT INTO usuario (UsuarioId, UsuarioContrasena, UsuarioNombre, UsuarioApellido,
              UsuarioCorreo, UsuarioIsAdmin, UsuarioEstado, LocalId)
           VALUES (?, '', ?, 'Test', '', 'N', 'I', 0)`,
          [id, nombre]
        );
      }
      const caja = await q(
        `INSERT INTO caja (CajaDescripcion, CajaMonto) VALUES ('TEST-CC', 0)`
      );
      cajaId = caja.insertId;

      // Turno de A, cerrado SIN diferencia guardada (cierre viejo): se
      // reconstruye. Esperado = 100.000 + 50.000 + 20.000 (cancha cuenta
      // como efectivo) − 10.000 = 160.000; declaró 130.000 → faltante 30.000.
      await mov(A, `${ANIO}-03-02 08:00:00.5`, 2, 2, 100000, "Apertura");
      await mov(A, `${ANIO}-03-02 09:00:00.5`, 2, 1, 50000);
      await mov(A, `${ANIO}-03-02 09:10:00.5`, 2, 4, 30000);
      await mov(A, `${ANIO}-03-02 09:20:00.5`, 2, 7, 20000);
      await mov(A, `${ANIO}-03-02 09:30:00.5`, 1, 8, 10000, "Basurero");
      await mov(A, `${ANIO}-03-02 20:00:00.5`, 1, 2, 130000, "Cierre");

      // Turno de B, con diferencia guardada al cerrar: sobrante 5.000.
      const apB = await mov(B, `${ANIO}-03-03 08:00:00.5`, 2, 2, 50000, "Apertura");
      await mov(B, `${ANIO}-03-03 09:00:00.5`, 2, 6, 70000);
      // B anula un cobro de cancha: egreso grupo 10, no es un gasto.
      await mov(B, `${ANIO}-03-03 09:30:00.5`, 1, 10, 20000, "Anul. Contado #1");
      const ciB = await mov(B, `${ANIO}-03-03 20:00:00.5`, 1, 2, 35000, "Cierre",
        { esperado: 30000, diferencia: -5000 });

      // A corrige el turno de B (carga un gasto que faltó).
      await q(
        `INSERT INTO correccioncaja (UsuarioId, CorreccionCajaFecha, CorreccionCajaEntidad,
            CorreccionCajaEntidadId, CorreccionCajaAccion, AperturaId, CierreId,
            CorreccionCajaMotivo, CorreccionCajaAntes, CorreccionCajaDespues)
         VALUES (?, ?, 'REGISTRO', 1, 'CARGAR', ?, ?, 'Faltó cargar', 'null'::jsonb,
                 '{"RegistroDiarioCajaMonto": 9000}'::jsonb)`,
        [A, `${ANIO}-03-04 10:00:00.5`, apB, ciB]
      );

      // Fuera del período pedido: no tiene que contar.
      await mov(A, `${ANIO}-04-01 10:00:00.5`, 2, 1, 999999);

      respuesta = await pedir(`${ANIO}-03-01`, `${ANIO}-03-31`);
    });

    after(async () => {
      if (!db) return;
      try {
        await limpiar();
      } finally {
        await db.end();
      }
    });

    const fila = (id) => respuesta.usuarios.find((u) => u.usuarioId === id);

    test("cobros por medio, sin aperturas y sin lo que cae fuera del período", () => {
      const a = fila(A);
      assert.equal(a.nombre, "Ana Test");
      assert.equal(a.cobros.efectivo, 50000);
      assert.equal(a.cobros.pos, 30000);
      assert.equal(a.cobros.cancha, 20000);
      assert.equal(a.cobros.total, 100000);
      assert.equal(fila(B).cobros.transferencia, 70000);
    });

    test("gastos sin las anulaciones; la anulación cuenta para quien la hizo", () => {
      assert.deepEqual(fila(A).gastos, { cantidad: 1, monto: 10000 });
      assert.deepEqual(fila(B).gastos, { cantidad: 0, monto: 0 });
      assert.deepEqual(fila(B).anulaciones, { cantidad: 1, monto: 20000 });
    });

    test("diferencia de un cierre viejo reconstruida como en el ticket", () => {
      assert.deepEqual(fila(A).turnos, { cantidad: 1, conDiferencia: 1, faltantes: 30000, sobrantes: 0 });
    });

    test("diferencia guardada al cerrar", () => {
      assert.deepEqual(fila(B).turnos, { cantidad: 1, conDiferencia: 1, faltantes: 0, sobrantes: 5000 });
      const t = respuesta.turnosConDiferencia.find((x) => x.usuarioId === B);
      assert.equal(t.diferencia, -5000);
      assert.equal(t.declarado, 35000);
      assert.equal(t.correccionesPosteriores, 1);
    });

    test("corrección: la hizo A sobre el turno de B", () => {
      assert.equal(fila(A).correccionesHechas, 1);
      assert.equal(fila(B).correccionesDeOtros, 1);
      const d = respuesta.detalle.find((x) => x.tipo === "Carga de movimiento #1");
      assert.equal(d.hechoPor, A);
      assert.equal(d.turnoDe, B);
      assert.equal(d.monto, 9000);
      assert.equal(d.motivo, "Faltó cargar");
    });

    test("anulación de un pago viejo: cuenta por la marca aunque editen el detalle", async () => {
      // Mayo, fuera del período de los demás tests.
      const id = await mov(A, `${ANIO}-05-02 10:00:00.5`, 1, 6, 45000, "Ajuste");
      await q("UPDATE registrodiariocaja SET AnulaPagoId = 77 WHERE RegistroDiarioCajaId = ?", [id]);
      const r = await pedir(`${ANIO}-05-01`, `${ANIO}-05-31`);
      const a = r.usuarios.find((u) => u.usuarioId === A);
      assert.deepEqual(a.anulaciones, { cantidad: 1, monto: 45000 });
      assert.deepEqual(a.gastos, { cantidad: 0, monto: 0 });
      assert.equal(r.detalle.find((x) => x.hechoPor === A).tipo, "Anulación pago #77");
    });

    test("fechas inválidas responden 400", async () => {
      await assert.rejects(pedir(`${ANIO}-03-31`, `${ANIO}-03-01`), /respondió 400/);
    });
  }
);
