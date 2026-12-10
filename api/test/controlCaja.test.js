// Armado del reporte "Control de caja por usuario". Qué movimiento se trae
// de la base se prueba en test/integration/controlCaja.test.js; acá va la
// clasificación y los totales.
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const {
  medioDeCobro,
  esEgresoDeAnulacion,
  descripcionEgresoAnulacion,
  montoCorreccion,
  armarControlCaja,
} = require("../utils/controlCaja");

describe("medioDeCobro", () => {
  test("grupo de ingreso → medio", () => {
    assert.equal(medioDeCobro(1), "efectivo");
    assert.equal(medioDeCobro(3), "credito");
    assert.equal(medioDeCobro(4), "pos");
    assert.equal(medioDeCobro(5), "voucher");
    assert.equal(medioDeCobro(6), "transferencia");
    assert.equal(medioDeCobro(7), "cancha");
    assert.equal(medioDeCobro(99), "otros");
  });
});

describe("esEgresoDeAnulacion", () => {
  test("anulación de cobro de cancha (grupo 10)", () => {
    assert.equal(esEgresoDeAnulacion({ TipoGastoGrupoId: 10, Detalle: "Anul. Contado #5" }), true);
  });
  test("anulación de pago viejo, sin vínculo: marcada con AnulaPagoId", () => {
    assert.equal(
      esEgresoDeAnulacion({ TipoGastoGrupoId: 6, AnulaPagoId: 12, Detalle: "Anul. pago #12 Juan" }),
      true
    );
  });
  test("la marca vale aunque hayan editado el detalle", () => {
    assert.equal(
      esEgresoDeAnulacion({ TipoGastoGrupoId: 6, AnulaPagoId: 12, Detalle: "Ajuste" }),
      true
    );
    assert.equal(
      descripcionEgresoAnulacion({ TipoGastoGrupoId: 6, AnulaPagoId: 12, Detalle: "Ajuste" }),
      "Anulación pago #12"
    );
  });
  test("el texto solo ya no alcanza: sin marca es un gasto", () => {
    assert.equal(
      esEgresoDeAnulacion({ TipoGastoGrupoId: 6, AnulaPagoId: null, Detalle: "Anul. pago #12 Juan" }),
      false
    );
  });
  test("un gasto común no es anulación", () => {
    assert.equal(esEgresoDeAnulacion({ TipoGastoGrupoId: 8, Detalle: "Pago de basurero" }), false);
    assert.equal(esEgresoDeAnulacion({ TipoGastoGrupoId: 8, Detalle: null }), false);
  });
});

describe("montoCorreccion", () => {
  const c = (accion, entidad, antes, despues) => ({
    CorreccionCajaAccion: accion,
    CorreccionCajaEntidad: entidad,
    CorreccionCajaAntes: antes,
    CorreccionCajaDespues: despues,
  });

  test("ANULAR: suma de los ingresos que se borraron de la caja", () => {
    const antes = {
      venta: { Total: 50000 },
      movimientos: [
        { TipoGastoId: 2, TipoGastoGrupoId: 1, RegistroDiarioCajaMonto: 30000 },
        { TipoGastoId: 2, TipoGastoGrupoId: 4, RegistroDiarioCajaMonto: 20000 },
      ],
    };
    assert.equal(montoCorreccion(c("ANULAR", "VENTA", antes, {})), 50000);
  });

  test("ANULAR sin movimientos: total de la venta o monto del pago", () => {
    assert.equal(montoCorreccion(c("ANULAR", "VENTA", { venta: { Total: 7000 }, movimientos: [] }, {})), 7000);
    assert.equal(montoCorreccion(c("ANULAR", "PAGO", { pago: { PagoMonto: 150000 }, movimientos: [] }, {})), 150000);
  });

  test("CARGAR: monto de lo cargado (venta o movimiento)", () => {
    assert.equal(montoCorreccion(c("CARGAR", "VENTA", null, { Total: 7000 })), 7000);
    assert.equal(montoCorreccion(c("CARGAR", "REGISTRO", null, { RegistroDiarioCajaMonto: 40000 })), 40000);
  });

  test("EDITAR/ELIMINAR/METODO de un movimiento: su monto anterior", () => {
    assert.equal(montoCorreccion(c("EDITAR", "REGISTRO", { RegistroDiarioCajaMonto: 9000 }, { RegistroDiarioCajaMonto: 8000 })), 9000);
    assert.equal(montoCorreccion(c("ELIMINAR", "REGISTRO", { RegistroDiarioCajaMonto: 9000 }, null)), 9000);
  });

  test("acepta el JSON como texto y devuelve null si no hay monto", () => {
    assert.equal(montoCorreccion(c("CARGAR", "REGISTRO", "null", '{"RegistroDiarioCajaMonto": 5}')), 5);
    assert.equal(montoCorreccion(c("METODO", "PAGO", {}, {})), null);
  });
});

describe("armarControlCaja", () => {
  const usuarios = [
    { usuarioId: "ana", nombre: "Ana" },
    { usuarioId: "beto", nombre: "Beto" },
  ];
  const base = {
    usuarios,
    cobros: [
      { usuarioId: "ana", grupo: 1, cantidad: 3, monto: 300000 },
      { usuarioId: "ana", grupo: 4, cantidad: 1, monto: 100000 },
      { usuarioId: "ana", grupo: 7, cantidad: 2, monto: 160000 },
      { usuarioId: "beto", grupo: 6, cantidad: 1, monto: 50000 },
    ],
    egresos: [
      { id: 1, usuarioId: "ana", fecha: "2026-11-02 10:00", TipoGastoGrupoId: 8, Detalle: "Basurero", monto: 40000 },
      { id: 2, usuarioId: "ana", fecha: "2026-11-03 10:00", TipoGastoGrupoId: 10, Detalle: "Anul. Contado #5", monto: 80000 },
    ],
    turnos: [
      { usuarioId: "ana", aperturaId: 10, cierreId: 20, cierreFecha: "2026-11-02 22:00", caja: "Caja 1", declarado: 290000, diferencia: 10000, correccionesPosteriores: 0 },
      { usuarioId: "ana", aperturaId: 30, cierreId: 40, cierreFecha: "2026-11-03 22:00", caja: "Caja 1", declarado: 100000, diferencia: -5000, correccionesPosteriores: 1 },
      { usuarioId: "beto", aperturaId: 50, cierreId: 60, cierreFecha: "2026-11-04 22:00", caja: "Caja 2", declarado: 50000, diferencia: 0, correccionesPosteriores: 0 },
    ],
    correcciones: [
      { id: 7, fecha: "2026-11-05 09:00", usuarioId: "beto", duenoTurno: "ana", CorreccionCajaEntidad: "VENTA", CorreccionCajaEntidadId: 47, CorreccionCajaAccion: "ANULAR", CorreccionCajaMotivo: "Error", CorreccionCajaAntes: { venta: { Total: 7000 }, movimientos: [] }, CorreccionCajaDespues: {} },
      { id: 8, fecha: "2026-11-05 10:00", usuarioId: "ana", duenoTurno: "ana", CorreccionCajaEntidad: "REGISTRO", CorreccionCajaEntidadId: 99, CorreccionCajaAccion: "CARGAR", CorreccionCajaMotivo: "Faltó", CorreccionCajaAntes: null, CorreccionCajaDespues: { RegistroDiarioCajaMonto: 20000 } },
    ],
  };

  const fila = (r, id) => r.usuarios.find((u) => u.usuarioId === id);

  test("cobros por medio y total por usuario", () => {
    const ana = fila(armarControlCaja(base), "ana");
    assert.deepEqual(ana.cobros, {
      efectivo: 300000, credito: 0, pos: 100000, voucher: 0,
      transferencia: 0, cancha: 160000, otros: 0, total: 560000, cantidad: 6,
    });
  });

  test("gastos sin contar las anulaciones; anulaciones aparte", () => {
    const ana = fila(armarControlCaja(base), "ana");
    assert.deepEqual(ana.gastos, { cantidad: 1, monto: 40000 });
    // Ana anuló un cobro de cancha (egreso grupo 10).
    assert.deepEqual(ana.anulaciones, { cantidad: 1, monto: 80000 });
    // Beto anuló una venta (corrección ANULAR).
    assert.deepEqual(fila(armarControlCaja(base), "beto").anulaciones, { cantidad: 1, monto: 7000 });
  });

  test("turnos: faltantes y sobrantes por separado", () => {
    const ana = fila(armarControlCaja(base), "ana");
    assert.deepEqual(ana.turnos, { cantidad: 2, conDiferencia: 2, faltantes: 10000, sobrantes: 5000 });
  });

  test("correcciones hechas y correcciones que otros hicieron sobre sus turnos", () => {
    const r = armarControlCaja(base);
    assert.equal(fila(r, "ana").correccionesHechas, 1); // el CARGAR
    assert.equal(fila(r, "beto").correccionesHechas, 0); // ANULAR cuenta como anulación
    assert.equal(fila(r, "ana").correccionesDeOtros, 1); // Beto anuló en su turno
    assert.equal(fila(r, "beto").correccionesDeOtros, 0);
  });

  test("lista de turnos con diferencia, de mayor faltante a mayor sobrante", () => {
    const r = armarControlCaja(base);
    assert.deepEqual(
      r.turnosConDiferencia.map((t) => [t.cierreId, t.diferencia, t.usuarioNombre]),
      [
        [20, 10000, "Ana"],
        [40, -5000, "Ana"],
      ]
    );
  });

  test("turno creado para un día sin caja: se describe como tal", () => {
    const r = armarControlCaja({
      ...base,
      correcciones: [
        { id: 9, fecha: "2026-12-07 09:00", usuarioId: "ana", duenoTurno: "ana", CorreccionCajaEntidad: "TURNO", CorreccionCajaEntidadId: 70, CorreccionCajaAccion: "CREAR", CorreccionCajaMotivo: "No se abrió la caja", CorreccionCajaAntes: null, CorreccionCajaDespues: { CajaId: 3 } },
      ],
    });
    const d = r.detalle.find((x) => x.tipo.includes("día sin caja"));
    assert.ok(d, JSON.stringify(r.detalle.map((x) => x.tipo)));
    assert.equal(d.tipo, "Turno cargado de un día sin caja");
  });

  test("detalle de anulaciones y correcciones, por fecha", () => {
    const r = armarControlCaja(base);
    assert.deepEqual(
      r.detalle.map((d) => [d.tipo, d.hechoPorNombre, d.monto, d.turnoDeNombre]),
      [
        ["Anulación cobro cancha", "Ana", 80000, null],
        ["Anulación venta #47", "Beto", 7000, "Ana"],
        ["Carga de movimiento #99", "Ana", 20000, "Ana"],
      ]
    );
  });

  test("totales generales y orden por total cobrado", () => {
    const r = armarControlCaja(base);
    assert.deepEqual(r.usuarios.map((u) => u.usuarioId), ["ana", "beto"]);
    assert.deepEqual(r.totales, {
      cobrado: 610000,
      gastos: 40000,
      faltantes: 10000,
      sobrantes: 5000,
      anulaciones: 2,
      cancelaciones: 0,
      correcciones: 1,
      turnos: 3,
    });
  });

  test("un usuario sin nombre en la tabla usuario se muestra por su id", () => {
    const r = armarControlCaja({ ...base, usuarios: [] });
    assert.equal(fila(r, "ana").nombre, "ana");
  });
});

describe("armarControlCaja: cancelaciones de suscripciones y reservas", () => {
  const r = armarControlCaja({
    usuarios: [
      { usuarioId: "ana", nombre: "Ana" },
      { usuarioId: "beto", nombre: "Beto" },
    ],
    cobros: [],
    egresos: [],
    turnos: [],
    correcciones: [],
    cambiosEstado: [
      { usuarioId: "ana", fecha: "2026-11-02 10:00", entidad: "SUSCRIPCION", entidadId: 12, antes: "A", despues: "C",
        datos: { cliente: "ANA LOPEZ", plan: "MUSCULACION", inicio: "2026-11-01", fin: "2026-11-30" } },
      { usuarioId: "ana", fecha: "2026-11-03 10:00", entidad: "RESERVA", entidadId: 5, antes: "R", despues: "ELIMINADA",
        datos: { cliente: "JUAN", cancha: "Cancha 1", fecha: "2026-12-05", horaInicio: "2026-12-05 18:00:00", horaFin: "2026-12-05 19:00:00", monto: 150000 } },
      { usuarioId: "beto", fecha: "2026-11-04 10:00", entidad: "RESERVA", entidadId: 6, antes: "X", despues: "P",
        datos: { cliente: "LUIS", cancha: "Cancha 2", fecha: "2026-12-06", horaInicio: "2026-12-06 18:00:00", horaFin: "2026-12-06 19:00:00", monto: 90000 } },
      // Suspender no es de control: no aparece.
      { usuarioId: "beto", fecha: "2026-11-05 10:00", entidad: "SUSCRIPCION", entidadId: 13, antes: "A", despues: "S", datos: {} },
    ],
  });
  const fila = (id) => r.usuarios.find((u) => u.usuarioId === id);

  test("cancelaciones y eliminaciones cuentan para quien las hizo, con el monto de la reserva", () => {
    assert.deepEqual(fila("ana").cancelaciones, { cantidad: 2, monto: 150000 });
    assert.deepEqual(fila("beto").cancelaciones, { cantidad: 0, monto: 0 });
    assert.equal(r.totales.cancelaciones, 2);
  });

  test("no se mezclan con las anulaciones de cobros", () => {
    assert.deepEqual(fila("ana").anulaciones, { cantidad: 0, monto: 0 });
  });

  test("el detalle lista cancelación, eliminación y reactivación, no la suspensión", () => {
    assert.deepEqual(
      r.detalle.map((d) => [d.tipo, d.hechoPorNombre, d.motivo, d.monto]),
      [
        ["Cancelación suscripción #12", "Ana", "ANA LOPEZ · MUSCULACION · 01/11/2026 a 30/11/2026", null],
        ["Eliminación reserva #5", "Ana", "JUAN · Cancha 1 · 05/12/2026 18:00 a 19:00", 150000],
        ["Reactivación reserva #6 (a pagada)", "Beto", "LUIS · Cancha 2 · 06/12/2026 18:00 a 19:00", 90000],
      ]
    );
  });

  test("sin cambios de estado: cancelaciones en cero", () => {
    const v = armarControlCaja({ usuarios: [], cobros: [{ usuarioId: "ana", grupo: 1, cantidad: 1, monto: 1 }], egresos: [], turnos: [], correcciones: [] });
    assert.deepEqual(v.usuarios[0].cancelaciones, { cantidad: 0, monto: 0 });
    assert.equal(v.totales.cancelaciones, 0);
  });
});
