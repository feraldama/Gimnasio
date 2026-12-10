// Controllers para los 3 reportes graficos pedidos por el cliente
// (ver migracion 002 y el whiteboard).
//
// Cada endpoint devuelve un arreglo listo para graficar; el frontend solo lo
// pinta. Los parametros `anio` y `mes` se asumen del calendario gregoriano.

const db = require("../config/db");
const Configuracion = require("../models/configuracion.model");
const CanchaReserva = require("../models/canchaReserva.model");
const { CanchaTarifa, siglaDia } = require("../models/canchaTarifa.model");
const Suscripcion = require("../models/suscripcion.model");
const Pago = require("../models/pago.model");
const {
  toLocalISODate,
  addDaysLocal,
  toLocalSQLDateTime,
} = require("../utils/dateUtils");
const {
  SQL_DESDE_CON_APERTURAS,
  turnoDeApertura,
  registrosDelTurno,
} = require("../utils/turnoCaja");
const {
  diferenciaAlCerrar,
  diferenciaActual,
  correccionDelDeclarado,
} = require("../utils/ticketCierre");
const { armarControlCaja } = require("../utils/controlCaja");
const { fechaDeCorte, armarPerfil } = require("../utils/perfilSocios");
const { sendError } = require("../utils/errors");
const {
  semanaDelMes,
  rangoMes,
  mesAnteriorDe,
  armarMetaSocios,
} = require("../utils/metaSocios");
const {
  parseRangoDias,
  resumirSociosRecuperar,
  armarSeguimiento,
} = require("../utils/sociosRecuperar");
const { armarIngresosPorPlan } = require("../utils/ingresosPorPlan");
const { numeroWhatsApp } = require("../utils/whatsapp");
const ContactoSocio = require("../models/contactoSocio.model");
const CambioEstado = require("../models/cambioEstado.model");
const {
  diaOperativoDe,
  obtenerHoraCorte,
  sqlDiaOperativo,
  sqlDiaOperativoPago,
} = require("../utils/diaOperativo");

// Horario operativo de Cancha: configurable via `configuracion`. Defaults
// pensados como horario tipico de un gym/club paraguayo. Leer las claves
// vivas en cada request para que un cambio en Ajustes impacte sin reiniciar.
async function obtenerHorarioOperativo() {
  const inicio = await Configuracion.getNumero("CANCHA_HORA_INICIO", 6);
  const fin = await Configuracion.getNumero("CANCHA_HORA_FIN", 23);
  // Sanity: si configuran mal (fin <= inicio) volvemos al default.
  if (fin <= inicio) return { inicio: 6, fin: 23, horasPorDia: 17 };
  return { inicio, fin, horasPorDia: fin - inicio };
}

function parseAnioMes(req) {
  const anio = parseInt(req.query.anio, 10);
  const mes = parseInt(req.query.mes, 10);
  if (!anio || anio < 2000 || anio > 2999) {
    return { error: "Parametro anio invalido" };
  }
  if (!mes || mes < 1 || mes > 12) {
    return { error: "Parametro mes invalido (1-12)" };
  }
  return { anio, mes };
}

function diasEnMes(anio, mes) {
  return new Date(anio, mes, 0).getDate();
}

const RE_FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;
// Tope del rango. Con paso mensual son ~120 puntos de serie, que la base
// resuelve sin problema; más que eso ya no es un reporte, es un volcado.
const RANGO_MAXIMO_DIAS = 3660;

/**
 * Valida `?fechaDesde=&fechaHasta=` (ambas 'YYYY-MM-DD', inclusive).
 * Devuelve `{ error }` con un mensaje para el usuario, o el rango parseado
 * junto con la cantidad de días que abarca.
 */
function parseRangoFechas(req) {
  const desde = String(req.query.fechaDesde || "").trim();
  const hasta = String(req.query.fechaHasta || "").trim();
  if (!RE_FECHA_ISO.test(desde) || !RE_FECHA_ISO.test(hasta)) {
    return { error: "Parametros fechaDesde y fechaHasta requeridos (YYYY-MM-DD)" };
  }
  // Comparación lexicográfica: con el formato ISO equivale a comparar fechas
  // y evita construir Dates (que desplazarían el día por zona horaria).
  if (desde > hasta) {
    return { error: "fechaDesde no puede ser posterior a fechaHasta" };
  }
  const [ya, ma, da] = desde.split("-").map(Number);
  const [yb, mb, dbb] = hasta.split("-").map(Number);
  const inicio = new Date(ya, ma - 1, da);
  const fin = new Date(yb, mb - 1, dbb);
  // El regex sólo mira la FORMA: '2026-02-31' y '2026-13-01' la pasan. El
  // constructor de Date no falla con esos, los desborda en silencio (al 3 de
  // marzo y al 1 de enero de 2027). Si dejáramos pasar el string original,
  // Postgres lo rechaza al castear a ::date y el usuario recibe un 500
  // "Error interno" en vez de saber que escribió mal la fecha. Comparar el
  // ida y vuelta es lo que detecta el desborde.
  if (
    isNaN(inicio.getTime()) ||
    isNaN(fin.getTime()) ||
    toLocalISODate(inicio) !== desde ||
    toLocalISODate(fin) !== hasta
  ) {
    return { error: "Fechas invalidas (revisar dia y mes)" };
  }
  const dias = Math.round((fin - inicio) / 86400000) + 1;
  if (dias > RANGO_MAXIMO_DIAS) {
    return {
      error: `El rango no puede superar ${RANGO_MAXIMO_DIAS} dias (pediste ${dias})`,
    };
  }
  return { desde, hasta, dias };
}

/**
 * Grano de la serie según el largo del rango, para que el gráfico nunca pase
 * de ~100 puntos. Un año día por día son 365 barras ilegibles en pantalla y
 * una consulta 52 veces más cara que la semanal, sin decir nada más.
 */
function pasoParaRango(dias) {
  if (dias <= 92) return "dia";
  if (dias <= 400) return "semana";
  return "mes";
}

// Exportadas para poder testear la validación sin levantar la base: es el
// borde por donde entra texto del usuario y donde una fecha imposible
// ('2026-02-31') se convertía en un 500 en vez de un mensaje entendible.
exports.parseRangoFechas = parseRangoFechas;
exports.pasoParaRango = pasoParaRango;

// ============================================================
// RESUMEN POR LOCAL (Gimnasio / Salón / total general)
// ============================================================
// Datos para el reporte consolidado por local. Cada fuente se atribuye a un
// local con la clave que la representa de verdad:
//   - ventas            → venta.AlmacenId (el POS vende desde el almacén del
//                          local del usuario; AlmacenId == LocalId)
//   - suscripciones     → local del usuario que cobró (pago.PagoUsuarioId).
//                          No se usa la caja: un pago sólo llega a la caja si
//                          había una abierta.
//   - movimientos caja  → caja.LocalId (migración 022)
//   - créditos / stock  → venta.AlmacenId / productoalmacen.AlmacenId
// Lo que no tiene local (0) se devuelve igual: el cliente lo muestra en una
// columna "Sin local" sólo si aparece.
//
// La cancha queda afuera a propósito (decisión del cliente: no se usa).
//
// Los alias van en snake_case: el adapter de la base renombra a PascalCase
// los nombres que coinciden con columnas reales (ver config/db.js), y
// `localid` lo convertiría en `LocalId`.
exports.resumenLocal = async (req, res) => {
  try {
    const { desde, hasta, error } = parseRangoFechas(req);
    if (error) return res.status(400).json({ error });
    // Día de trabajo: lo vendido antes de la hora de corte cuenta para el día
    // anterior (utils/diaOperativo.js). Los pagos toman la hora de su
    // movimiento de caja.
    const horaCorte = await obtenerHoraCorte();
    const diaVenta = sqlDiaOperativo("v.VentaFecha", horaCorte);
    const diaPago = sqlDiaOperativoPago("p", horaCorte);

    const queryAsync = (sql, params) =>
      new Promise((resolve, reject) => {
        db.query(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
      });

    const sqlLocales = `
      SELECT LocalId, LocalNombre FROM local WHERE LocalId <> 0 ORDER BY LocalId
    `;
    const sqlVentas = `
      SELECT v.AlmacenId AS local_id,
             v.VentaTipo AS tipo,
             COUNT(*)::int AS cantidad,
             COALESCE(SUM(v.Total), 0)::bigint AS total
      FROM venta v
      WHERE ${diaVenta} BETWEEN ?::date AND ?::date
      GROUP BY v.AlmacenId, v.VentaTipo
    `;
    const sqlSuscripciones = `
      SELECT COALESCE(u.LocalId, 0) AS local_id,
             p.PagoTipo AS tipo,
             COUNT(*)::int AS cantidad,
             COALESCE(SUM(p.PagoMonto), 0)::bigint AS total
      FROM pago p
      LEFT JOIN usuario u ON u.UsuarioId = p.PagoUsuarioId
      WHERE ${diaPago} BETWEEN ?::date AND ?::date
      GROUP BY COALESCE(u.LocalId, 0), p.PagoTipo
    `;
    // Ventas cobradas (algo entregado) que no dejaron ningún movimiento en
    // caja: pasa cuando se vende con la caja del usuario cerrada. Esa plata no
    // aparece en ningún cierre, así que es lo primero a revisar ante un
    // faltante. El detalle de caja termina en "N°: <VentaId>" (venta.controller).
    const sqlVentasSinCaja = `
      SELECT v.VentaId, v.VentaFecha, v.AlmacenId AS local_id, v.VentaTipo,
             v.Total, v.VentaEntrega, v.VentaUsuario
      FROM venta v
      WHERE ${diaVenta} BETWEEN ?::date AND ?::date
        AND v.VentaEntrega > 0
        AND NOT EXISTS (
          SELECT 1 FROM registrodiariocaja r
          WHERE r.TipoGastoId = 2
            AND r.RegistroDiarioCajaDetalle ILIKE 'Venta%'
            AND r.RegistroDiarioCajaDetalle ~ (': ' || v.VentaId::text || '$')
        )
      ORDER BY v.VentaId
    `;
    // Saldos al día de hoy (no dependen del rango).
    const sqlCreditos = `
      SELECT v.AlmacenId AS local_id,
             COUNT(*)::int AS cantidad,
             COALESCE(SUM(v.Total - COALESCE(v.VentaEntrega, 0)), 0)::bigint AS saldo
      FROM venta v
      WHERE v.VentaTipo = 'CR' AND v.Total - COALESCE(v.VentaEntrega, 0) > 0
      GROUP BY v.AlmacenId
    `;
    // Misma fórmula que el reporte "Stock valorizado" (cajas a precio
    // promedio + unidades sueltas a precio promedio / unidades por caja), pero
    // con el stock de cada almacén.
    const sqlStock = `
      SELECT pa.AlmacenId AS local_id,
             COALESCE(SUM(
               COALESCE(pa.ProductoAlmacenStock, 0) * COALESCE(p.ProductoPrecioPromedio, 0)
               + COALESCE(pa.ProductoAlmacenStockUnitario, 0) *
                 CASE WHEN COALESCE(p.ProductoCantidadCaja, 0) > 0
                      THEN COALESCE(p.ProductoPrecioPromedio, 0)::numeric / p.ProductoCantidadCaja
                      ELSE 0 END
             ), 0)::bigint AS valor
      FROM productoalmacen pa
      JOIN producto p ON p.ProductoId = pa.ProductoId
      WHERE COALESCE(pa.ProductoAlmacenStock, 0) > 0
         OR COALESCE(pa.ProductoAlmacenStockUnitario, 0) > 0
      GROUP BY pa.AlmacenId
    `;
    // Movimientos de caja con un día de margen a cada lado (como /rango): el
    // cliente arma los turnos apertura→cierre y recorta por fecha local.
    const sqlCaja = `
      SELECT r.*, c.CajaDescripcion, c.LocalId
      FROM registrodiariocaja r
      LEFT JOIN Caja c ON r.CajaId = c.CajaId
      WHERE DATE(r.RegistroDiarioCajaFecha) >= ${SQL_DESDE_CON_APERTURAS}
        AND DATE(r.RegistroDiarioCajaFecha) <= (?::date + 1)
      ORDER BY r.RegistroDiarioCajaId ASC
    `;
    // Un día de margen como antes, y además hasta la apertura de los turnos
    // que cierran en el rango (utils/turnoCaja.js).
    const desdeMargen = addDaysLocal(desde, -1);
    const hastaMargen = addDaysLocal(hasta, 1);

    const [locales, ventas, suscripciones, ventasSinCaja, creditos, stock, caja] =
      await Promise.all([
        queryAsync(sqlLocales, []),
        queryAsync(sqlVentas, [desde, hasta]),
        queryAsync(sqlSuscripciones, [desde, hasta]),
        queryAsync(sqlVentasSinCaja, [desde, hasta]),
        queryAsync(sqlCreditos, []),
        queryAsync(sqlStock, []),
        queryAsync(sqlCaja, [desdeMargen, desdeMargen, hastaMargen, desdeMargen, hasta]),
      ]);

    res.json({
      fechaDesde: desde,
      fechaHasta: hasta,
      horaCorte,
      locales,
      ventas,
      suscripciones,
      ventasSinCaja,
      creditos,
      stock,
      caja,
    });
  } catch (error) {
    console.error("Error en resumen por local:", error);
    sendError(res, error, 500);
  }
};

// semanaDelMes (utils/metaSocios) mapea un dia (1-31) a la semana del mes con
// bucketing fijo: 1-7 -> 1, 8-14 -> 2, 15-21 -> 3, 22-fin -> 4. Da exactamente
// 4 buckets sin importar el largo del mes, que es lo que el cliente dibujo en
// la pizarra (S1..S4).

// ============================================================
// GIMNASIO - Meta de socios del mes (S1..S4)
// ============================================================
// Personas distintas que pagaron en el mes contra META_SOCIOS_MENSUAL. Cada
// persona cuenta una vez, en la semana de su primer pago del mes.
// Definiciones en utils/metaSocios.js.
exports.gimnasioMetaSocios = async (req, res) => {
  try {
    const { anio, mes, error } = parseAnioMes(req);
    if (error) return res.status(400).json({ error });

    const [meta, horaCorte] = await Promise.all([
      Configuracion.getNumero("META_SOCIOS_MENSUAL", 200),
      obtenerHoraCorte(),
    ]);
    // El mes pedido y el anterior (para comparar al mismo día).
    const ant = mesAnteriorDe(anio, mes);
    const [porDia, porDiaAnterior] = await Promise.all(
      [rangoMes(anio, mes), rangoMes(ant.anio, ant.mes)].map((r) =>
        Pago.personasQuePagaronPorDia(r.desde, r.hasta, horaCorte)
      )
    );
    // 'YYYY-MM-DD' → día del mes, que es lo que agrupa por semana.
    const aFilas = (lista) =>
      lista.map((f) => ({
        dia: Number(String(f.dia).slice(8, 10)),
        personas: f.personas,
      }));

    res.json(
      armarMetaSocios({
        anio,
        mes,
        meta,
        // Día de trabajo: a las 2 de la mañana todavía es "ayer".
        hoy: diaOperativoDe(new Date(), horaCorte),
        filas: aFilas(porDia),
        filasMesAnterior: aFilas(porDiaAnterior),
      })
    );
  } catch (e) {
    sendError(res, e, 500);
  }
};

const consultar = (sql, params) =>
  new Promise((resolve, reject) => {
    db.query(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });

// ============================================================
// GIMNASIO - Socios para recuperar (gerencia)
// ============================================================
// Clientes cuya última cobertura venció hace entre diasDesde y diasHasta
// días, sin plan vigente ni futuro. Definiciones en utils/sociosRecuperar.js.
exports.gimnasioSociosRecuperar = async (req, res) => {
  try {
    const rango = parseRangoDias(req.query);
    if (rango.error) return res.status(400).json({ error: rango.error });
    const { diasDesde, diasHasta } = rango;
    const hoy = toLocalISODate(new Date());

    const filas = await consultar(
      `WITH ultima AS (
         SELECT DISTINCT ON (s.ClienteId)
                s.ClienteId, s.SuscripcionFechaFin AS fin, p.PlanNombre AS plan_nombre
           FROM suscripcion s
           JOIN plan p ON p.PlanId = s.PlanId
          WHERE s.SuscripcionEstado <> 'C'
          ORDER BY s.ClienteId, s.SuscripcionFechaFin DESC, s.SuscripcionId DESC
       )
       SELECT u.ClienteId AS cliente_id,
              c.ClienteNombre AS nombre,
              c.ClienteApellido AS apellido,
              c.ClienteTelefono AS telefono,
              u.plan_nombre,
              u.fin::text AS fecha_vencimiento,
              (?::date - u.fin)::int AS dias_sin_plan,
              h.suscripciones,
              h.total_pagado,
              kv.contacto_veces, ku.contacto_fecha, ku.contacto_usuario,
              ku.contacto_usuario_nombre
         FROM ultima u
         JOIN clientes c ON c.ClienteId = u.ClienteId
         JOIN LATERAL (
           SELECT COUNT(*)::int AS suscripciones,
                  COALESCE(SUM((SELECT COALESCE(SUM(pg.PagoMonto), 0)
                                  FROM pago pg
                                 WHERE pg.SuscripcionId = s2.SuscripcionId)), 0)::bigint
                    AS total_pagado
             FROM suscripcion s2
            WHERE s2.ClienteId = u.ClienteId
              AND s2.SuscripcionEstado <> 'C'
         ) h ON true
         ${ContactoSocio.sqlUltimoContacto("u.ClienteId", "u.fin")}
        WHERE (?::date - u.fin) BETWEEN ? AND ?
        ORDER BY u.fin DESC, c.ClienteNombre, c.ClienteApellido`,
      [hoy, hoy, diasDesde, diasHasta]
    );

    const data = filas.map((f) => ({
      clienteId: Number(f.cliente_id),
      nombre: f.nombre || "",
      apellido: f.apellido || "",
      telefono: f.telefono || "",
      whatsapp: numeroWhatsApp(f.telefono),
      planNombre: f.plan_nombre,
      fechaVencimiento: f.fecha_vencimiento,
      diasSinPlan: Number(f.dias_sin_plan),
      suscripciones: Number(f.suscripciones),
      totalPagado: Number(f.total_pagado),
      contacto: ContactoSocio.contactoDeFila(f),
    }));

    const DIAS_SEGUIMIENTO = 30;
    const seg = await ContactoSocio.seguimiento(addDaysLocal(hoy, -(DIAS_SEGUIMIENTO - 1)));

    res.json({
      fecha: hoy,
      diasDesde,
      diasHasta,
      data,
      resumen: resumirSociosRecuperar(data),
      seguimiento: armarSeguimiento({ dias: DIAS_SEGUIMIENTO, ...seg }),
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// Registra que el usuario le escribió por WhatsApp a un socio de la lista
// (al tocar el botón). Devuelve su contacto actual para mostrarlo.
exports.gimnasioContactarSocio = async (req, res) => {
  try {
    const texto = String(req.params.clienteId ?? "");
    const clienteId = Number(texto);
    if (!/^\d+$/.test(texto) || clienteId <= 0 || clienteId > 2147483647) {
      return res.status(400).json({ error: "Cliente inválido" });
    }
    const r = await ContactoSocio.registrar(clienteId, req.user?.id ?? null);
    if (!r.existe) return res.status(404).json({ error: "Cliente no encontrado" });
    // contacto null: quedó guardado pero ya no cuenta para la lista (renovó).
    res.status(201).json({ contacto: r.contacto });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// ============================================================
// GIMNASIO - Perfil de los socios (Reportes Gráficos)
// ============================================================
// Socios activos a la fecha de corte por sexo, edad y plan, más la lista de
// los que tienen datos a corregir. Definiciones en utils/perfilSocios.js.
exports.gimnasioPerfilSocios = async (req, res) => {
  try {
    const { anio, mes, error } = parseAnioMes(req);
    if (error) return res.status(400).json({ error });
    const fechaCorte = fechaDeCorte(anio, mes, toLocalISODate(new Date()));

    // Misma regla de activos que el Tablero (contarMes): ver
    // Suscripcion.sociosActivosAl.
    const socios = await Suscripcion.sociosActivosAl(fechaCorte);

    res.json({ anio, mes, ...armarPerfil({ fechaCorte, socios }) });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// ============================================================
// CAJA - Control de caja por usuario (gerencia)
// ============================================================
// Por cajero: cobros por medio, gastos, turnos con faltante/sobrante,
// anulaciones y correcciones de caja del período. Fuentes y definiciones en
// utils/controlCaja.js. Todas las fechas van por día de trabajo.
exports.cajaControlUsuarios = async (req, res) => {
  try {
    const rango = parseRangoFechas(req);
    if (rango.error) return res.status(400).json({ error: rango.error });
    const { desde, hasta } = rango;
    const horaCorte = await obtenerHoraCorte();
    const diaCaja = sqlDiaOperativo("r.RegistroDiarioCajaFecha", horaCorte);
    const diaCorreccion = sqlDiaOperativo("c.CorreccionCajaFecha", horaCorte);

    const [usuarios, cobros, egresos, cierres, correcciones, cambiosEstado] = await Promise.all([
      consultar(
        `SELECT UsuarioId AS usuario_id,
                TRIM(UsuarioNombre || ' ' || UsuarioApellido) AS nombre
           FROM usuario`,
        []
      ),
      // Ingresos de caja (sin aperturas) por usuario y grupo = medio.
      consultar(
        `SELECT r.UsuarioId AS usuario_id, r.TipoGastoGrupoId AS grupo,
                COUNT(*)::int AS cantidad,
                COALESCE(SUM(r.RegistroDiarioCajaMonto), 0)::bigint AS monto
           FROM registrodiariocaja r
          WHERE r.TipoGastoId = 2 AND r.TipoGastoGrupoId <> 2
            AND ${diaCaja} BETWEEN ?::date AND ?::date
          GROUP BY r.UsuarioId, r.TipoGastoGrupoId`,
        [desde, hasta]
      ),
      // Egresos (sin cierres), uno por fila: hay que separar anulaciones.
      consultar(
        `SELECT r.RegistroDiarioCajaId AS id, r.UsuarioId AS usuario_id,
                to_char(r.RegistroDiarioCajaFecha, 'YYYY-MM-DD HH24:MI') AS fecha,
                r.TipoGastoGrupoId AS grupo, r.RegistroDiarioCajaDetalle AS detalle,
                r.AnulaPagoId AS anula_pago_id,
                r.RegistroDiarioCajaMonto AS monto
           FROM registrodiariocaja r
          WHERE r.TipoGastoId = 1 AND r.TipoGastoGrupoId <> 2
            AND ${diaCaja} BETWEEN ?::date AND ?::date`,
        [desde, hasta]
      ),
      // Cierres del período con la apertura de su turno (misma caja y
      // usuario, la última antes del cierre: ver utils/turnoCaja.js).
      consultar(
        `SELECT r.RegistroDiarioCajaId AS cierre_id, ap.ap_id AS apertura_id
           FROM registrodiariocaja r
           JOIN LATERAL (
             SELECT MAX(a.RegistroDiarioCajaId) AS ap_id
               FROM registrodiariocaja a
              WHERE a.CajaId = r.CajaId AND a.UsuarioId = r.UsuarioId
                AND a.TipoGastoId = 2 AND a.TipoGastoGrupoId = 2
                AND a.RegistroDiarioCajaId < r.RegistroDiarioCajaId
           ) ap ON ap.ap_id IS NOT NULL
          WHERE r.TipoGastoId = 1 AND r.TipoGastoGrupoId = 2
            AND ${diaCaja} BETWEEN ?::date AND ?::date
          ORDER BY r.RegistroDiarioCajaId`,
        [desde, hasta]
      ),
      // Correcciones con el dueño del turno corregido.
      consultar(
        `SELECT c.*, to_char(c.CorreccionCajaFecha, 'YYYY-MM-DD HH24:MI') AS fecha_txt,
                a.UsuarioId AS dueno_turno
           FROM correccioncaja c
           LEFT JOIN registrodiariocaja a ON a.RegistroDiarioCajaId = c.AperturaId
          WHERE ${diaCorreccion} BETWEEN ?::date AND ?::date
          ORDER BY c.CorreccionCajaId`,
        [desde, hasta]
      ),
      // Cancelaciones, eliminaciones y reactivaciones de suscripciones y
      // reservas, con quién las hizo (migración 030).
      CambioEstado.cambiosEnRango(desde, hasta, horaCorte),
    ]);

    // Diferencia al cerrar de cada turno, igual que el ticket de cierre:
    // la guardada (migración 026) o reconstruida en cierres viejos.
    const turnos = await conConexion(async (conn) => {
      const out = [];
      for (const c of cierres) {
        const turno = await turnoDeApertura(conn, Number(c.apertura_id));
        if (!turno || Number(turno.cierreId) !== Number(c.cierre_id)) continue;
        const registros = await registrosDelTurno(conn, turno);
        const [corrTurno] = await conn.query(
          `SELECT * FROM correccioncaja WHERE AperturaId = ? ORDER BY CorreccionCajaId`,
          [turno.aperturaId]
        );
        const cierreReg = registros.find(
          (r) => Number(r.RegistroDiarioCajaId) === Number(turno.cierreId)
        );
        out.push({
          usuarioId: turno.usuarioId,
          aperturaId: turno.aperturaId,
          cierreId: turno.cierreId,
          cierreFecha: toLocalSQLDateTime(new Date(turno.cierreFecha)).slice(0, 16),
          caja: turno.apertura.CajaDescripcion || `Caja ${turno.cajaId}`,
          declarado: Number(cierreReg?.RegistroDiarioCajaMonto) || 0,
          diferencia: diferenciaAlCerrar({
            cierre: cierreReg,
            apertura: turno.apertura,
            registros,
            correcciones: corrTurno,
            turno,
          }),
          correccionesPosteriores: corrTurno.filter((x) => x.CierreId != null).length,
          // Hoy, con las correcciones y el declarado corregido (S4): se
          // muestra al lado; los totales del usuario siguen con la de cierre.
          diferenciaActual: diferenciaActual({
            apertura: turno.apertura,
            cierre: cierreReg,
            registros,
          }),
          declaradoCorregido: correccionDelDeclarado(corrTurno, turno.cierreId),
        });
      }
      return out;
    });

    res.json({
      fechaDesde: desde,
      fechaHasta: hasta,
      ...armarControlCaja({
        usuarios: usuarios.map((u) => ({
          usuarioId: u.usuario_id,
          nombre: u.nombre || u.usuario_id,
        })),
        cobros: cobros.map((r) => ({
          usuarioId: r.usuario_id,
          grupo: Number(r.grupo),
          cantidad: Number(r.cantidad),
          monto: Number(r.monto),
        })),
        egresos: egresos.map((r) => ({
          id: Number(r.id),
          usuarioId: r.usuario_id,
          fecha: r.fecha,
          TipoGastoGrupoId: Number(r.grupo),
          Detalle: r.detalle,
          AnulaPagoId: r.anula_pago_id == null ? null : Number(r.anula_pago_id),
          monto: Number(r.monto),
        })),
        turnos,
        cambiosEstado,
        correcciones: correcciones.map((c) => ({
          ...c,
          id: Number(c.CorreccionCajaId),
          fecha: c.fecha_txt,
          usuarioId: c.UsuarioId,
          duenoTurno: c.dueno_turno,
        })),
      }),
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

async function conConexion(fn) {
  const conn = await db.promise().getConnection();
  try {
    return await fn(conn);
  } finally {
    conn.release();
  }
}

// ============================================================
// GIMNASIO - Ingresos por plan (gerencia)
// ============================================================
// Ingreso cobrado, suscripciones, personas y vigentes por plan en un rango
// de fechas. El total cierra contra la línea Gimnasio del Tablero mensual
// (mismo día de trabajo). Definiciones en utils/ingresosPorPlan.js.
exports.gimnasioIngresosPorPlan = async (req, res) => {
  try {
    const rango = parseRangoFechas(req);
    if (rango.error) return res.status(400).json({ error: rango.error });
    const { desde, hasta } = rango;
    const diaPago = sqlDiaOperativoPago("pg0", await obtenerHoraCorte());

    // Pagos del período con su plan y cliente. Se arma una vez y se usa para
    // el detalle por plan y para el total de personas distintas.
    const pagosDelPeriodo = `
      SELECT s.PlanId AS plan_id, s.SuscripcionId AS suscripcion_id,
             s.ClienteId AS cliente_id, pg0.PagoMonto AS monto
        FROM pago pg0
        JOIN suscripcion s ON s.SuscripcionId = pg0.SuscripcionId
       WHERE ${diaPago} BETWEEN ?::date AND ?::date`;

    const [filas, [tot]] = await Promise.all([
      consultar(
        `WITH pp AS (${pagosDelPeriodo}),
         por_plan AS (
           SELECT plan_id,
                  COUNT(DISTINCT suscripcion_id)::int AS suscripciones,
                  COUNT(DISTINCT cliente_id)::int AS personas,
                  SUM(monto)::bigint AS ingreso
             FROM pp GROUP BY plan_id
         ),
         vig AS (
           SELECT PlanId AS plan_id, COUNT(DISTINCT ClienteId)::int AS vigentes
             FROM suscripcion
            WHERE SuscripcionEstado <> 'C'
              AND ?::date BETWEEN SuscripcionFechaInicio AND SuscripcionFechaFin
            GROUP BY PlanId
         )
         SELECT pl.PlanId AS plan_id, pl.PlanNombre AS plan_nombre,
                pl.PlanPrecio AS plan_precio, pl.PlanActivo AS plan_activo,
                COALESCE(pp.suscripciones, 0) AS suscripciones,
                COALESCE(pp.personas, 0) AS personas,
                COALESCE(pp.ingreso, 0)::bigint AS ingreso,
                COALESCE(v.vigentes, 0) AS vigentes
           FROM plan pl
           LEFT JOIN por_plan pp ON pp.plan_id = pl.PlanId
           LEFT JOIN vig v ON v.plan_id = pl.PlanId
          WHERE pl.PlanActivo = 1 OR pp.plan_id IS NOT NULL`,
        [desde, hasta, hasta]
      ),
      consultar(
        `SELECT COUNT(DISTINCT cliente_id)::int AS personas
           FROM (${pagosDelPeriodo}) pp`,
        [desde, hasta]
      ),
    ]);

    res.json({
      fechaDesde: desde,
      fechaHasta: hasta,
      ...armarIngresosPorPlan({
        filas: filas.map((f) => ({
          planId: f.plan_id,
          planNombre: f.plan_nombre,
          planPrecio: f.plan_precio,
          planActivo: Number(f.plan_activo) === 1,
          suscripciones: f.suscripciones,
          personas: f.personas,
          ingreso: f.ingreso,
          vigentes: f.vigentes,
        })),
        personasTotal: tot ? tot.personas : 0,
      }),
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// ============================================================
// GIMNASIO - Reporte de ocupacion mensual (S1..S4)
// ============================================================
// Cuenta inscripciones (suscripcion.SuscripcionFechaInicio) cayendo en cada
// semana del mes y calcula la tasa acumulada respecto de R (capacidad).
exports.gimnasioOcupacion = async (req, res) => {
  try {
    const { anio, mes, error } = parseAnioMes(req);
    if (error) return res.status(400).json({ error });

    const R = await Configuracion.getNumero(
      "GIMNASIO_CAPACIDAD_MENSUAL",
      250
    );

    const sql = `
      SELECT EXTRACT(DAY FROM SuscripcionFechaInicio)::int AS dia,
             COUNT(*)::int AS inscriptos
      FROM suscripcion
      WHERE EXTRACT(YEAR FROM SuscripcionFechaInicio)::int = ?
        AND EXTRACT(MONTH FROM SuscripcionFechaInicio)::int = ?
        AND SuscripcionEstado <> 'C'
      GROUP BY dia
    `;
    db.query(sql, [anio, mes], (err, rows) => {
      if (err) return sendError(res, err, 500);
      const semanas = [0, 0, 0, 0];
      for (const r of rows) {
        const s = semanaDelMes(r.dia);
        semanas[s - 1] += r.inscriptos;
      }
      let acumulado = 0;
      const data = semanas.map((isr, i) => {
        acumulado += isr;
        return {
          semana: `S${i + 1}`,
          inscriptos: isr,
          acumulado,
          capacidad: R,
          ocupacionPct: R > 0 ? Number(((acumulado / R) * 100).toFixed(2)) : 0,
        };
      });
      res.json({
        anio,
        mes,
        capacidad: R,
        data,
        totalInscriptos: acumulado,
        ocupacionFinalPct: R > 0 ? Number(((acumulado / R) * 100).toFixed(2)) : 0,
      });
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// ============================================================
// CANCHA - Reporte de ingreso diario (D1..D30)
// ============================================================
exports.canchaDiario = async (req, res) => {
  try {
    const { anio, mes, error } = parseAnioMes(req);
    if (error) return res.status(400).json({ error });

    const meta = await Configuracion.getNumero("CANCHA_META_DIARIA", 800000);

    const rows = await CanchaReserva.ingresoPorDia(anio, mes);
    const dias = diasEnMes(anio, mes);
    const porDia = new Map(rows.map((r) => [r.dia, r]));
    const data = [];
    let totalIngreso = 0;
    let diasConIngreso = 0;
    for (let d = 1; d <= dias; d++) {
      const r = porDia.get(d);
      const ingreso = r ? Number(r.ingreso) : 0;
      const reservas = r ? r.reservas : 0;
      totalIngreso += ingreso;
      if (ingreso > 0) diasConIngreso++;
      data.push({
        dia: d,
        etiqueta: `D${d}`,
        ingreso,
        reservas,
        meta,
        cumplimientoPct: meta > 0 ? Number(((ingreso / meta) * 100).toFixed(2)) : 0,
      });
    }
    res.json({
      anio,
      mes,
      meta,
      data,
      totalIngreso,
      diasConIngreso,
      promedioDiario:
        diasConIngreso > 0 ? Math.round(totalIngreso / diasConIngreso) : 0,
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// ============================================================
// CANTINA - Reporte de rotacion diaria
// ============================================================
// Formula del whiteboard:
//   D_n = $Recaudada / ($I + Stock($))  (al cierre)
// donde:
//   $Recaudada = suma de ventas del dia
//   $I         = efectivo en caja al cierre (saldo final de movimientos)
//   Stock($)   = valor monetario del stock (sum(stock * precio_promedio))
//
// Para dias pasados Stock($) se aproxima con el snapshot actual de stock —
// reconstruir el inventario historico requiere recorrer compras/ventas y
// queda fuera del alcance de esta primera version.
exports.cantinaDiario = async (req, res) => {
  try {
    const { anio, mes, error } = parseAnioMes(req);
    if (error) return res.status(400).json({ error });

    // Días de trabajo: la madrugada cuenta para el día anterior
    // (utils/diaOperativo.js).
    const horaCorte = await obtenerHoraCorte();
    const diaVenta = sqlDiaOperativo("VentaFecha", horaCorte);
    const diaCaja = sqlDiaOperativo("RegistroDiarioCajaFecha", horaCorte);

    // Recaudado por dia (todas las ventas, no solo CO).
    const sqlVentas = `
      SELECT EXTRACT(DAY FROM ${diaVenta})::int AS dia,
             COALESCE(SUM(Total), 0)::bigint AS recaudado,
             COUNT(*)::int AS cantidad
      FROM venta
      WHERE EXTRACT(YEAR FROM ${diaVenta})::int = ?
        AND EXTRACT(MONTH FROM ${diaVenta})::int = ?
      GROUP BY dia
    `;
    // Movimiento NETO de caja del dia.
    //
    // El comentario original decia "positivos y negativos segun
    // TipoGastoGrupoId", pero la consulta sumaba `RegistroDiarioCajaMonto` sin
    // mirar el tipo: los montos se guardan siempre positivos y el signo lo da
    // `TipoGastoId` (1 = EGRESOS, 2 = INGRESOS). Es decir que una compra
    // sumaba igual que una venta y el denominador quedaba inflado. Corregido:
    // los egresos restan.
    //
    // LIMITACIONES QUE SIGUEN (necesitan definicion del cliente, no codigo):
    //   - Cuenta como efectivo los cobros por POS, voucher y transferencia,
    //     que no entran al cajon fisico.
    //   - Es el neto del dia, no el saldo acumulado de la caja.
    //   - `Stock($)` mas abajo usa el snapshot ACTUAL de stock incluso para
    //     dias pasados, asi que el historico de la rotacion no es exacto.
    // Mientras eso no se defina, la serie sirve para comparar dias entre si,
    // no como cifra contable. El resultado del negocio se lee en el tablero
    // mensual (controllers/tablero.controller.js), que si separa cobrado de
    // egresos con las exclusiones correctas.
    const sqlCaja = `
      SELECT EXTRACT(DAY FROM ${diaCaja})::int AS dia,
             COALESCE(SUM(
               CASE WHEN TipoGastoId = 2
                    THEN RegistroDiarioCajaMonto
                    ELSE -RegistroDiarioCajaMonto END
             ), 0)::bigint AS efectivo
      FROM registrodiariocaja
      WHERE EXTRACT(YEAR FROM ${diaCaja})::int = ?
        AND EXTRACT(MONTH FROM ${diaCaja})::int = ?
      GROUP BY dia
    `;
    // Valor del stock (snapshot actual).
    const sqlStock = `
      SELECT COALESCE(SUM(ProductoStock * ProductoPrecioPromedio), 0)::bigint AS valorstock
      FROM producto
      WHERE ProductoStock > 0
    `;

    const queryAsync = (sql, params) =>
      new Promise((resolve, reject) => {
        db.query(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
      });

    const [ventasRows, cajaRows, stockRows] = await Promise.all([
      queryAsync(sqlVentas, [anio, mes]),
      queryAsync(sqlCaja, [anio, mes]),
      queryAsync(sqlStock, []),
    ]);
    const valorStockActual = Number(stockRows[0]?.valorstock || 0);

    const ventasPorDia = new Map(ventasRows.map((r) => [r.dia, r]));
    const cajaPorDia = new Map(cajaRows.map((r) => [r.dia, r]));
    const dias = diasEnMes(anio, mes);

    const data = [];
    let totalRecaudado = 0;
    for (let d = 1; d <= dias; d++) {
      const v = ventasPorDia.get(d);
      const c = cajaPorDia.get(d);
      const recaudado = v ? Number(v.recaudado) : 0;
      const cantidadVentas = v ? v.cantidad : 0;
      const efectivo = c ? Number(c.efectivo) : 0;
      totalRecaudado += recaudado;
      const denominador = efectivo + valorStockActual;
      const rotacionPct =
        denominador > 0
          ? Number(((recaudado / denominador) * 100).toFixed(2))
          : 0;
      data.push({
        dia: d,
        etiqueta: `D${d}`,
        recaudado,
        cantidadVentas,
        efectivo,
        valorStock: valorStockActual,
        rotacionPct,
      });
    }

    res.json({
      anio,
      mes,
      valorStockActual,
      data,
      totalRecaudado,
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// ============================================================
// CANCHA - Heatmap día de semana × hora (horas pico)
// ============================================================
// Cuenta reservas activas por (día de semana × hora) para detectar bandas
// pico. Día 0 = Lunes, 6 = Domingo (matchea con el orden visual del cliente).
// `horaInicio`/`horaFin` vienen del horario operativo configurado.
exports.canchaHeatmap = async (req, res) => {
  try {
    const { anio, mes, error } = parseAnioMes(req);
    if (error) return res.status(400).json({ error });
    const canchaIdFiltro = req.query.canchaId
      ? parseInt(req.query.canchaId, 10)
      : null;
    const horario = await obtenerHorarioOperativo();

    const queryAsync = (sql, params) =>
      new Promise((resolve, reject) => {
        db.query(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
      });

    const sqlParams = [anio, mes];
    let sql = `
      SELECT r.CanchaReservaFecha,
             CAST(r.CanchaReservaHoraInicio AS TEXT) AS hora_inicio_txt,
             CAST(r.CanchaReservaHoraFin AS TEXT) AS hora_fin_txt,
             r.CanchaReservaEstado,
             r.CanchaReservaMonto
      FROM cancha_reserva r
      WHERE EXTRACT(YEAR FROM r.CanchaReservaFecha)::int = ?
        AND EXTRACT(MONTH FROM r.CanchaReservaFecha)::int = ?
        AND r.CanchaReservaEstado <> 'X'
    `;
    if (canchaIdFiltro) {
      sql += " AND r.CanchaId = ?";
      sqlParams.push(canchaIdFiltro);
    }
    const rows = await queryAsync(sql, sqlParams);

    // Matriz 7 (días) × N (horas). Usamos día 0=Lun para alinear con UI.
    const horas = [];
    for (let h = horario.inicio; h < horario.fin; h++) horas.push(h);
    // celdas: Map "dia-hora" → { reservas, ingreso }
    const celdas = new Map();
    let totalReservas = 0;
    let totalIngreso = 0;

    for (const r of rows) {
      const fechaStr = String(r.CanchaReservaFecha).split("T")[0];
      const [yy, mm, dd] = fechaStr.split("-").map(Number);
      const dt = new Date(yy, mm - 1, dd);
      // 0=Dom..6=Sab → mapeamos a 0=Lun..6=Dom
      const diaJS = dt.getDay();
      const dia = diaJS === 0 ? 6 : diaJS - 1;
      const hi = String(r.hora_inicio_txt || "").slice(11, 13);
      const hora = parseInt(hi, 10);
      if (!Number.isFinite(hora)) continue;
      // Solo contamos si entra en el horario operativo
      if (hora < horario.inicio || hora >= horario.fin) continue;
      const k = `${dia}-${hora}`;
      if (!celdas.has(k)) celdas.set(k, { reservas: 0, ingreso: 0 });
      const c = celdas.get(k);
      c.reservas += 1;
      c.ingreso += Number(r.CanchaReservaMonto || 0);
      totalReservas++;
      totalIngreso += Number(r.CanchaReservaMonto || 0);
    }

    // Construir matriz completa
    const matriz = [];
    for (let dia = 0; dia < 7; dia++) {
      for (const hora of horas) {
        const c = celdas.get(`${dia}-${hora}`) || { reservas: 0, ingreso: 0 };
        matriz.push({ dia, hora, reservas: c.reservas, ingreso: c.ingreso });
      }
    }

    // Top 5 horas pico
    const top = matriz
      .filter((c) => c.reservas > 0)
      .sort((a, b) => b.reservas - a.reservas)
      .slice(0, 5);

    // Total por día (para mostrar día más activo)
    const porDia = Array.from({ length: 7 }, (_, d) => {
      const reservas = matriz
        .filter((c) => c.dia === d)
        .reduce((a, c) => a + c.reservas, 0);
      const ingreso = matriz
        .filter((c) => c.dia === d)
        .reduce((a, c) => a + c.ingreso, 0);
      return { dia: d, reservas, ingreso };
    });

    res.json({
      anio,
      mes,
      horario,
      horas,
      matriz,
      top,
      porDia,
      totales: { reservas: totalReservas, ingreso: totalIngreso },
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// ============================================================
// CANCHA - Desglose mensual (por cancha + por banda + ocupación)
// ============================================================
// Para cada reserva PAGADA del mes determinamos la banda de tarifa que se
// le habría aplicado (matcheo por día de semana + hora de inicio) y
// agrupamos. La banda se evalúa para fines de reporte aunque la reserva
// pueda haberse cobrado con un monto manual.
exports.canchaDesglose = async (req, res) => {
  try {
    const { anio, mes, error } = parseAnioMes(req);
    if (error) return res.status(400).json({ error });
    // Filtro opcional: cuando llega ?canchaId=N restringimos canchas y reservas
    // a esa sola. Sirve para drillear el reporte por cancha individual.
    const canchaIdFiltro = req.query.canchaId
      ? parseInt(req.query.canchaId, 10)
      : null;

    const queryAsync = (sql, params) =>
      new Promise((resolve, reject) => {
        db.query(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
      });

    // Canchas (todas o solo la filtrada).
    const canchas = canchaIdFiltro
      ? await queryAsync(
          "SELECT CanchaId, CanchaNombre, CanchaActiva FROM cancha WHERE CanchaId = ? ORDER BY CanchaId",
          [canchaIdFiltro]
        )
      : await queryAsync(
          "SELECT CanchaId, CanchaNombre, CanchaActiva FROM cancha ORDER BY CanchaId",
          []
        );

    // Reservas del mes (opcionalmente filtradas por cancha).
    const reservasParams = [anio, mes];
    let sqlReservas = `
      SELECT r.CanchaReservaId,
             r.CanchaId,
             r.CanchaReservaEstado,
             r.CanchaReservaMonto,
             r.CanchaReservaFecha,
             CAST(r.CanchaReservaHoraInicio AS TEXT) AS hora_inicio_txt,
             CAST(r.CanchaReservaHoraFin AS TEXT) AS hora_fin_txt
      FROM cancha_reserva r
      WHERE EXTRACT(YEAR FROM r.CanchaReservaFecha)::int = ?
        AND EXTRACT(MONTH FROM r.CanchaReservaFecha)::int = ?
    `;
    if (canchaIdFiltro) {
      sqlReservas += " AND r.CanchaId = ?";
      reservasParams.push(canchaIdFiltro);
    }
    sqlReservas += " ORDER BY r.CanchaReservaFecha, r.CanchaReservaHoraInicio";
    const reservas = await queryAsync(sqlReservas, reservasParams);

    // Cache de tarifas por cancha (las traemos una vez).
    const tarifasPorCancha = new Map();
    for (const c of canchas) {
      const ts = await CanchaTarifa.getByCancha(c.CanchaId);
      tarifasPorCancha.set(c.CanchaId, ts.filter((t) => t.CanchaTarifaActiva === 1));
    }

    // Helper: dada una reserva, devuelve la banda aplicable (la de mayor
    // prioridad cuyo día + hora inicio matchee). Si ninguna matchea
    // devuelve null (fallback: "Sin banda" en el desglose).
    function bandaParaReserva(r) {
      const tarifas = tarifasPorCancha.get(r.CanchaId) || [];
      if (!tarifas.length) return null;
      const fechaStr = String(r.CanchaReservaFecha).split("T")[0];
      const [y, m, d] = fechaStr.split("-").map(Number);
      const dia = siglaDia(new Date(y, m - 1, d));
      const hi = (r.hora_inicio_txt || "").slice(11, 16); // "HH:MM"
      let mejor = null;
      for (const t of tarifas) {
        const desde = String(t.CanchaTarifaHoraDesde).slice(0, 5);
        const hasta = String(t.CanchaTarifaHoraHasta).slice(0, 5);
        if (!t.CanchaTarifaDiasSemana.includes(dia)) continue;
        if (hi < desde || hi >= hasta) continue;
        if (!mejor || t.CanchaTarifaPrioridad > mejor.CanchaTarifaPrioridad) {
          mejor = t;
        }
      }
      return mejor;
    }

    // Helper: duración en horas desde dos strings "YYYY-MM-DD HH:MM:SS".
    function duracionHoras(hi, hf) {
      if (!hi || !hf) return 0;
      const a = hi.slice(11, 16);
      const b = hf.slice(11, 16);
      const [ah, am] = a.split(":").map(Number);
      const [bh, bm] = b.split(":").map(Number);
      const minutos = bh * 60 + bm - (ah * 60 + am);
      return minutos > 0 ? minutos / 60 : 0;
    }

    // Agregaciones.
    const porCancha = new Map();
    const porBanda = new Map();
    let totalIngreso = 0;
    let totalReservas = 0;
    let totalHorasOcupadas = 0;

    for (const r of reservas) {
      if (r.CanchaReservaEstado === "X") continue; // canceladas no cuentan
      const monto = Number(r.CanchaReservaMonto || 0);
      const horas = duracionHoras(r.hora_inicio_txt, r.hora_fin_txt);

      // Por cancha
      if (!porCancha.has(r.CanchaId)) {
        const cInfo = canchas.find((c) => c.CanchaId === r.CanchaId);
        porCancha.set(r.CanchaId, {
          canchaId: r.CanchaId,
          canchaNombre: cInfo?.CanchaNombre || `Cancha ${r.CanchaId}`,
          ingreso: 0,
          reservas: 0,
          horasOcupadas: 0,
        });
      }
      const agg = porCancha.get(r.CanchaId);
      agg.ingreso += monto;
      agg.reservas += 1;
      agg.horasOcupadas += horas;

      // Por banda
      const banda = bandaParaReserva(r);
      const key = banda ? `B${banda.CanchaTarifaId}` : "SIN_BANDA";
      if (!porBanda.has(key)) {
        porBanda.set(key, {
          bandaId: banda?.CanchaTarifaId ?? null,
          nombre:
            banda?.CanchaTarifaNombre ||
            (banda ? `Banda ${banda.CanchaTarifaId}` : "Sin banda definida"),
          ingreso: 0,
          reservas: 0,
        });
      }
      const aggB = porBanda.get(key);
      aggB.ingreso += monto;
      aggB.reservas += 1;

      totalIngreso += monto;
      totalReservas += 1;
      totalHorasOcupadas += horas;
    }

    // Ocupación por cancha: horas reservadas / (horas operativas × días del mes)
    const horario = await obtenerHorarioOperativo();
    const dias = diasEnMes(anio, mes);
    const horasDisponiblesPorCancha = horario.horasPorDia * dias;
    const porCanchaArr = canchas.map((c) => {
      const agg = porCancha.get(c.CanchaId) || {
        canchaId: c.CanchaId,
        canchaNombre: c.CanchaNombre,
        ingreso: 0,
        reservas: 0,
        horasOcupadas: 0,
      };
      const ocupacionPct =
        horasDisponiblesPorCancha > 0
          ? Number(
              ((agg.horasOcupadas / horasDisponiblesPorCancha) * 100).toFixed(2)
            )
          : 0;
      return {
        ...agg,
        horasOcupadas: Number(agg.horasOcupadas.toFixed(2)),
        horasDisponibles: horasDisponiblesPorCancha,
        ocupacionPct,
      };
    });

    const porBandaArr = Array.from(porBanda.values())
      .map((b) => ({
        ...b,
        ingreso: Number(b.ingreso),
      }))
      .sort((a, b) => b.ingreso - a.ingreso);

    const totalHorasDisponibles = horasDisponiblesPorCancha * canchas.length;
    const ocupacionTotalPct =
      totalHorasDisponibles > 0
        ? Number(
            ((totalHorasOcupadas / totalHorasDisponibles) * 100).toFixed(2)
          )
        : 0;

    res.json({
      anio,
      mes,
      horario,
      totales: {
        ingreso: totalIngreso,
        reservas: totalReservas,
        horasOcupadas: Number(totalHorasOcupadas.toFixed(2)),
        horasDisponibles: totalHorasDisponibles,
        ocupacionPct: ocupacionTotalPct,
      },
      porCancha: porCanchaArr,
      porBanda: porBandaArr,
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// ============================================================
// GIMNASIO - Suscripciones vigentes en un rango de fechas
// ============================================================
// El reporte de ocupación de más arriba cuenta INSCRIPCIONES (agrupa por
// SuscripcionFechaInicio), que responde "cuántos entraron este mes". Este
// responde la otra pregunta, que es la que hace el dueño: "cuántos socios
// vigentes tengo". Son números distintos y no intercambiables — un gimnasio
// con cero altas en un mes puede tener 300 vigentes.
//
// Parámetros:
//   fechaDesde, fechaHasta  (requeridos, 'YYYY-MM-DD', inclusive)
//   planId                  (opcional) restringe a un plan
//   incluirCanceladas=1     (opcional) suma canceladas y suspendidas
//   limite                  (opcional) corte de filas del detalle
//   comparar=1              (opcional) agrega los totales del período
//                           inmediatamente anterior, del mismo largo
exports.gimnasioSuscripcionesVigentes = async (req, res) => {
  try {
    const rango = parseRangoFechas(req);
    if (rango.error) return res.status(400).json({ error: rango.error });

    const planId = req.query.planId ? parseInt(req.query.planId, 10) : null;
    if (req.query.planId && (!planId || planId < 1)) {
      return res.status(400).json({ error: "Parametro planId invalido" });
    }
    const limiteCrudo = req.query.limite ? parseInt(req.query.limite, 10) : 500;
    const limiteDetalle = Math.min(
      Math.max(Number.isFinite(limiteCrudo) ? limiteCrudo : 500, 1),
      2000
    );
    const incluirCanceladas =
      req.query.incluirCanceladas === "1" ||
      req.query.incluirCanceladas === "true";
    const comparar =
      req.query.comparar === "1" || req.query.comparar === "true";

    const paso = pasoParaRango(rango.dias);

    // Período anterior: el bloque CONTIGUO de igual largo que termina el día
    // antes de `desde`. Para junio (30 días) da mayo entero; para "últimos 30
    // días" da los 30 anteriores. No se usa "el mismo mes del año pasado" a
    // propósito: el rango acá es libre, y desplazar un año un rango de 12 días
    // no significa nada. Igual largo es la única comparación que siempre vale.
    const rangoPrevio = comparar
      ? {
          desde: addDaysLocal(rango.desde, -rango.dias),
          hasta: addDaysLocal(rango.desde, -1),
        }
      : null;

    const [reporte, previo] = await Promise.all([
      Suscripcion.getReporteVigentes({
        desde: rango.desde,
        hasta: rango.hasta,
        paso,
        planId,
        incluirCanceladas,
        limiteDetalle,
      }),
      rangoPrevio
        ? Suscripcion.getReporteVigentes({
            desde: rangoPrevio.desde,
            hasta: rangoPrevio.hasta,
            planId,
            incluirCanceladas,
            // Del período anterior sólo interesan los totales: pedir la serie,
            // el detalle y el desglose para tirarlos duplicaría el costo.
            soloResumen: true,
          })
        : Promise.resolve(null),
    ]);

    // `pico` sirve para dimensionar la sala: el promedio esconde el peor día.
    //
    // OJO CON LA UNIDAD, y por eso los campos NO se llaman "promedioDiario" ni
    // "diaPico": ambos se calculan sobre los PUNTOS DE LA SERIE, y la serie es
    // diaria sólo cuando `paso === "dia"`. En un rango anual la serie es
    // semanal, así que el pico es el mejor punto muestreado — el día pico real
    // puede caer en una fecha que no se muestreó y ser más alto. El frontend
    // etiqueta según `paso` para no prometer precisión que no hay.
    let pico = null;
    for (const p of reporte.serie) {
      if (!pico || p.suscripciones > pico.suscripciones) pico = p;
    }
    const promedio = reporte.serie.length
      ? Number(
          (
            reporte.serie.reduce((a, p) => a + p.suscripciones, 0) /
            reporte.serie.length
          ).toFixed(2)
        )
      : 0;

    res.json({
      fechaDesde: rango.desde,
      fechaHasta: rango.hasta,
      dias: rango.dias,
      paso,
      planId,
      incluirCanceladas,
      resumen: { ...reporte.resumen, promedioSerie: promedio, pico },
      // null cuando no se pidió comparación. El frontend lo usa como
      // interruptor: sin esto, mostrar "0 vs 0" haría creer que el período
      // anterior estuvo vacío, cuando en realidad nunca se consultó.
      comparacion: previo
        ? { ...rangoPrevio, resumen: previo.resumen }
        : null,
      serie: reporte.serie,
      porPlan: reporte.porPlan,
      detalle: reporte.detalle,
      detalleTruncado: reporte.detalleTruncado,
      limiteDetalle: reporte.limiteDetalle,
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};

// KPIs en vivo para el Dashboard de gimnasio. Reemplaza los valores hardcoded
// ("Usuarios totales: 25", etc.) por métricas reales calculadas al vuelo.
//
// - sociosActivos: clientes distintos con al menos una suscripción cuya
//   vigencia incluye hoy (recalculado por fechas, no por la columna
//   `SuscripcionEstado` que puede haber quedado obsoleta).
// - proximosAVencer7d: suscripciones activas con FechaFin entre hoy y hoy+7.
// - cobradoHoy: suma de PagoMonto del día.
// - asistenciasHoy: cantidad de ingresos registrados hoy.
//
// Una sola request al backend; en frontend reemplaza 4 StatCards.
exports.dashboardGimnasioKpis = async (_req, res) => {
  try {
    const queryAsync = (sql, params) =>
      new Promise((resolve, reject) => {
        db.query(sql, params || [], (err, rows) => {
          if (err) reject(err);
          else resolve(rows);
        });
      });

    // Recalculamos vigencia por fechas, no por SuscripcionEstado, para no
    // depender de que la columna esté al día. C y S sí se respetan (son
    // estados manuales que no se recalculan).
    const [activosRow] = await queryAsync(
      `SELECT COUNT(DISTINCT ClienteId) AS n
       FROM suscripcion
       WHERE SuscripcionEstado NOT IN ('C', 'S')
         AND DATE(SuscripcionFechaInicio) <= CURRENT_DATE
         AND DATE(SuscripcionFechaFin) >= CURRENT_DATE`
    );

    const [proximosRow] = await queryAsync(
      `SELECT COUNT(*) AS n
       FROM suscripcion
       WHERE SuscripcionEstado NOT IN ('C', 'S')
         AND DATE(SuscripcionFechaFin) BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '7 days'`
    );

    const [cobradoRow] = await queryAsync(
      `SELECT COALESCE(SUM(PagoMonto), 0) AS total, COUNT(*) AS cant
       FROM pago
       WHERE DATE(PagoFecha) = CURRENT_DATE`
    );

    const [asistRow] = await queryAsync(
      `SELECT COUNT(*) AS n
       FROM asistencia
       WHERE DATE(AsistenciaFecha) = CURRENT_DATE`
    );

    res.json({
      sociosActivos: Number(activosRow?.n || 0),
      proximosAVencer7d: Number(proximosRow?.n || 0),
      cobradoHoy: Number(cobradoRow?.total || 0),
      cobrosHoy: Number(cobradoRow?.cant || 0),
      asistenciasHoy: Number(asistRow?.n || 0),
    });
  } catch (e) {
    sendError(res, e, 500);
  }
};
