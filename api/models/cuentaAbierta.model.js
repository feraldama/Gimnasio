// Cuentas abiertas: el "cuaderno" de torneos (migración 032).
//
// Anotar no mueve caja ni stock. La cuenta se cierra cuando se cobra por el
// POS: /venta/confirmar con CuentaAbiertaId llama a cerrarConVenta dentro de
// la misma transacción que crea la venta, así una cuenta nunca queda cobrada
// sin venta ni se cobra dos veces.
//
// Toda operación que cambia una cuenta bloquea su fila (FOR UPDATE) y
// verifica que siga abierta: dos cajeros pueden estar mirando la misma.
//
// Local: quien no es admin sólo opera las cuentas de su local. El
// controlador pasa `local` (el del usuario, o null si puede ver todos) y cada
// operación por id lo verifica con verificarLocal.
//
// Errores de negocio: objetos { status, message } (los pasa sendError tal
// cual; ver utils/errors.js).
const db = require("../config/db");
const { resumirPagos, totalCuentaConCombos } = require("../utils/cuentaAbierta");
const { turnoDeApertura } = require("../utils/turnoCaja");

const ESTADOS = { ABIERTA: "A", COBRADA: "C", CREDITO: "R", ANULADA: "X" };
const CLIENTE_SIN_NOMBRE = 1;

const fallo = (status, message) => ({ status, message });

async function enTransaccion(fn) {
  const conn = await db.promise().getConnection();
  try {
    await conn.beginTransaction();
    const r = await fn(conn);
    await conn.commit();
    return r;
  } catch (e) {
    try {
      await conn.rollback();
    } catch (rbErr) {
      console.error("Rollback falló:", rbErr);
    }
    throw e;
  } finally {
    conn.release();
  }
}

/** local null = sin restricción (admin). */
function verificarLocal(cuenta, local) {
  if (local && Number(cuenta.LocalId) !== Number(local)) {
    throw fallo(403, "La cuenta es de otro local");
  }
}

/** Bloquea la cuenta y exige que esté abierta (y del local). Devuelve la fila. */
/**
 * Local al que se limitan las operaciones por id: el del usuario si no es
 * admin; null (todos) para un admin o un usuario sin local asignado.
 */
async function alcanceDe(user) {
  if (user.isAdmin === "S") return null;
  const [rows] = await db
    .promise()
    .query("SELECT LocalId FROM usuario WHERE UsuarioId = ?", [user.id]);
  return Number(rows[0]?.LocalId) || null;
}

async function bloquearAbierta(conn, cuentaId, local = null) {
  const [rows] = await conn.query(
    "SELECT * FROM cuentaabierta WHERE CuentaAbiertaId = ? FOR UPDATE",
    [cuentaId]
  );
  const c = rows[0];
  if (!c) throw fallo(404, "La cuenta no existe");
  verificarLocal(c, local);
  if (c.CuentaAbiertaEstado !== ESTADOS.ABIERTA) {
    throw fallo(409, "La cuenta ya no está abierta (se cobró o se anuló)");
  }
  return c;
}

const SQL_ITEMS = `
  SELECT i.CuentaAbiertaItemId, i.CuentaAbiertaId, i.ProductoId,
         p.ProductoNombre, p.ProductoServicio,
         i.CuentaAbiertaItemCantidad, i.CuentaAbiertaItemPrecio,
         i.CuentaAbiertaItemFecha, i.UsuarioId,
         i.CuentaAbiertaItemAnulado, i.CuentaAbiertaItemAnuladoFecha,
         i.CuentaAbiertaItemAnuladoUsuario
    FROM cuentaabiertaitem i
    LEFT JOIN producto p ON p.ProductoId = i.ProductoId`;

const SQL_CUENTAS = `
  SELECT c.*, TRIM(COALESCE(cl.ClienteNombre, '') || ' ' || COALESCE(cl.ClienteApellido, '')) AS cliente_nombre
    FROM cuentaabierta c
    LEFT JOIN clientes cl ON cl.ClienteId = c.ClienteId`;

/** Agrega a cada cuenta sus líneas y el total (sin las anuladas, con combos). */
async function conItems(cuentas, { incluirAnulados }) {
  if (cuentas.length === 0) return [];
  const ids = cuentas.map((c) => c.CuentaAbiertaId);
  const [items] = await db.promise().query(
    `${SQL_ITEMS}
      WHERE i.CuentaAbiertaId = ANY(?::int[])
        ${incluirAnulados ? "" : "AND i.CuentaAbiertaItemAnulado = 'N'"}
      ORDER BY i.CuentaAbiertaItemId`,
    [ids]
  );
  // Los combos van en el total, como en el POS (utils/cuentaAbierta.totalCuentaConCombos).
  const [combos] = await db
    .promise()
    .query("SELECT ProductoId, ComboCantidad, ComboPrecio FROM combo");
  return cuentas.map((c) => {
    const propios = items.filter((i) => i.CuentaAbiertaId === c.CuentaAbiertaId);
    return { ...c, items: propios, total: totalCuentaConCombos(propios, combos) };
  });
}

/**
 * Turno de caja de cada cuenta cerrada (`c`): el que tenía abierto quien la
 * cerró. Es su última apertura hasta ese momento (la caja con la que cobra el
 * POS) y el primer cierre posterior, como en utils/turnoCaja.cierreDeApertura.
 * Va por fecha y usuario, no por la venta: una anulada no tiene venta y un
 * crédito entero no deja movimiento de caja. Así cada cuenta es de un solo
 * turno; la que se cerró sin caja abierta no es de ninguno.
 */
const SQL_TURNO_DE_CUENTA = `
  JOIN LATERAL (
    SELECT a.RegistroDiarioCajaId, a.CajaId, a.UsuarioId, a.RegistroDiarioCajaFecha
      FROM registrodiariocaja a
     WHERE a.UsuarioId = c.CuentaAbiertaUsuarioCierre
       AND a.TipoGastoId = 2 AND a.TipoGastoGrupoId = 2
       AND a.RegistroDiarioCajaFecha <= c.CuentaAbiertaCierre
     ORDER BY a.RegistroDiarioCajaFecha DESC, a.RegistroDiarioCajaId DESC
     LIMIT 1
  ) ap ON TRUE
  LEFT JOIN LATERAL (
    SELECT x.RegistroDiarioCajaFecha
      FROM registrodiariocaja x
     WHERE x.CajaId = ap.CajaId AND x.UsuarioId = ap.UsuarioId
       AND x.TipoGastoId = 1 AND x.TipoGastoGrupoId = 2
       AND x.RegistroDiarioCajaId > ap.RegistroDiarioCajaId
     ORDER BY x.RegistroDiarioCajaId
     LIMIT 1
  ) ci ON TRUE`;
const EN_TURNO = "(ci.RegistroDiarioCajaFecha IS NULL OR c.CuentaAbiertaCierre <= ci.RegistroDiarioCajaFecha)";

/**
 * Turnos de caja de los últimos `dias` para elegir en el historial, el último
 * primero: los que tienen cuentas cerradas del local, más todos los de las
 * cajas del local (aunque no tengan cuentas, pueden tener ventas directas).
 */
async function turnos({ localId, usuarioId, dias = 60 }) {
  const [rows] = await db.promise().query(
    `WITH con_cuentas AS (
       SELECT ap.RegistroDiarioCajaId AS ap_id, COUNT(*)::int AS cantidad
         FROM cuentaabierta c ${SQL_TURNO_DE_CUENTA}
        WHERE c.LocalId = ? AND c.CuentaAbiertaEstado IN ('C', 'R', 'X')
          AND c.CuentaAbiertaCierre >= CURRENT_DATE - ?::int AND ${EN_TURNO}
        GROUP BY ap.RegistroDiarioCajaId
     ), elegidos AS (
       SELECT ap_id, cantidad FROM con_cuentas
       UNION ALL
       SELECT a.RegistroDiarioCajaId, 0
         FROM registrodiariocaja a JOIN caja k ON k.CajaId = a.CajaId
        WHERE k.LocalId = ? AND a.TipoGastoId = 2 AND a.TipoGastoGrupoId = 2
          AND a.RegistroDiarioCajaFecha >= CURRENT_DATE - ?::int
          AND a.RegistroDiarioCajaId NOT IN (SELECT ap_id FROM con_cuentas)
     )
     SELECT e.ap_id AS id, k.CajaDescripcion AS caja, a.UsuarioId AS usuario,
            a.RegistroDiarioCajaFecha AS apertura, e.cantidad AS cantidad,
            (SELECT x.RegistroDiarioCajaFecha FROM registrodiariocaja x
              WHERE x.CajaId = a.CajaId AND x.UsuarioId = a.UsuarioId
                AND x.TipoGastoId = 1 AND x.TipoGastoGrupoId = 2
                AND x.RegistroDiarioCajaId > a.RegistroDiarioCajaId
              ORDER BY x.RegistroDiarioCajaId LIMIT 1) AS cierre
       FROM elegidos e
       JOIN registrodiariocaja a ON a.RegistroDiarioCajaId = e.ap_id
       LEFT JOIN caja k ON k.CajaId = a.CajaId
      ORDER BY a.RegistroDiarioCajaFecha DESC, a.RegistroDiarioCajaId DESC`,
    [localId, dias, localId, dias]
  );
  // Armado a mano: config/db.js renombra las columnas que salen de una tabla.
  return rows.map((r) => ({
    id: Number(r.id),
    caja: r.caja,
    usuario: r.usuario,
    apertura: r.apertura,
    cierre: r.cierre,
    cantidad: Number(r.cantidad),
    propio: r.usuario === usuarioId,
  }));
}

/**
 * Ventas del local hechas en un turno de caja sin pasar por una cuenta (POS
 * directo): cantidad, total y forma de pago. El turno sale de sus movimientos
 * de caja (utils/turnoCaja.perteneceAlTurno); una venta toda a crédito no deja
 * movimiento y va por usuario y fecha. Los cobros de crédito posteriores no
 * cuentan, como en conPagos.
 */
async function ventasDirectas({ localId, turno }) {
  const t = await turnoDeApertura(db.promise(), turno);
  if (!t) return { cantidad: 0, total: 0, pagos: resumirPagos([], 0) };
  const [ventas] = await db.promise().query(
    `WITH movs AS (
       SELECT r.VentaId, r.CajaId, r.UsuarioId, r.AperturaRef, r.RegistroDiarioCajaId
         FROM registrodiariocaja r
        WHERE r.VentaId IS NOT NULL AND r.TipoGastoId = 2
          AND NOT (r.RegistroDiarioCajaDetalle LIKE 'Cobro Crédito%')
     )
     SELECT v.VentaId, v.Total
       FROM venta v
      WHERE v.AlmacenId = ?
        AND NOT EXISTS (SELECT 1 FROM cuentaabierta c WHERE c.VentaId = v.VentaId)
        AND (
          v.VentaId IN (
            SELECT m.VentaId FROM movs m
             WHERE m.CajaId = ? AND m.UsuarioId = ?
               AND (m.AperturaRef = ? OR (m.AperturaRef IS NULL
                    AND m.RegistroDiarioCajaId >= ? AND m.RegistroDiarioCajaId <= COALESCE(?::int, 2147483647))))
          OR (v.VentaUsuario = ?
              AND v.VentaFecha >= (SELECT RegistroDiarioCajaFecha FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?)
              AND v.VentaFecha <= COALESCE(
                (SELECT RegistroDiarioCajaFecha FROM registrodiariocaja WHERE RegistroDiarioCajaId = ?), 'infinity')
              AND NOT EXISTS (SELECT 1 FROM movs m WHERE m.VentaId = v.VentaId))
        )`,
    [
      localId, t.cajaId, t.usuarioId, t.aperturaId, t.aperturaId, t.cierreId,
      // Las fechas se comparan en la base: un Date de JS las recorta a milisegundos.
      t.usuarioId, t.aperturaId, t.cierreId,
    ]
  );
  const total = ventas.reduce((a, v) => a + Number(v.Total), 0);
  if (ventas.length === 0) return { cantidad: 0, total: 0, pagos: resumirPagos([], 0) };
  const [movs] = await db.promise().query(
    `SELECT r.TipoGastoGrupoId AS grupo, r.RegistroDiarioCajaMonto AS monto
       FROM registrodiariocaja r
      WHERE r.VentaId = ANY(?::int[]) AND r.TipoGastoId = 2
        AND NOT (r.RegistroDiarioCajaDetalle LIKE 'Cobro Crédito%')`,
    [ventas.map((v) => v.VentaId)]
  );
  return { cantidad: ventas.length, total, pagos: resumirPagos(movs, total) };
}

/**
 * Cuentas de un local en los estados pedidos (por defecto, las abiertas). Con
 * `cierre` ("AAAA-MM-DD"), sólo las cerradas ese día; con `turno` (id de la
 * apertura de caja), sólo las cerradas en ese turno. Las últimas primero.
 */
async function listar({ localId, estados = [ESTADOS.ABIERTA], cierre = null, turno = null }) {
  if (turno) {
    const [delTurno] = await db.promise().query(
      `${SQL_CUENTAS} ${SQL_TURNO_DE_CUENTA}
        WHERE c.LocalId = ? AND c.CuentaAbiertaEstado = ANY(?::text[])
          AND ap.RegistroDiarioCajaId = ? AND ${EN_TURNO}
        ORDER BY c.CuentaAbiertaCierre DESC, c.CuentaAbiertaId DESC`,
      [localId, estados, turno]
    );
    return conPagos(await conItems(delTurno, { incluirAnulados: false }));
  }
  const [cuentas] = await db.promise().query(
    cierre
      ? `${SQL_CUENTAS}
          WHERE c.LocalId = ? AND c.CuentaAbiertaEstado = ANY(?::text[])
            AND c.CuentaAbiertaCierre >= ?::date AND c.CuentaAbiertaCierre < ?::date + 1
          ORDER BY c.CuentaAbiertaCierre DESC, c.CuentaAbiertaId DESC`
      : `${SQL_CUENTAS}
          WHERE c.LocalId = ? AND c.CuentaAbiertaEstado = ANY(?::text[])
          ORDER BY c.CuentaAbiertaId`,
    cierre ? [localId, estados, cierre, cierre] : [localId, estados]
  );
  const conLineas = await conItems(cuentas, { incluirAnulados: false });
  return cierre ? conPagos(conLineas) : conLineas;
}

/**
 * Agrega a cada cuenta cerrada cómo se cobró su venta (utils/cuentaAbierta.resumirPagos)
 * y cuánto (`cobrado`); null si no tiene venta (anulada). Los cobros de crédito posteriores llevan
 * el mismo VentaId pero no son del cobro de la cuenta: se dejan afuera, como
 * en movimientosDia.
 */
async function conPagos(cuentas) {
  const ventaIds = cuentas.map((c) => c.VentaId).filter((v) => v != null);
  if (ventaIds.length === 0) return cuentas.map((c) => ({ ...c, pagos: null, cobrado: null }));
  const [ventas] = await db
    .promise()
    .query("SELECT VentaId, Total FROM venta WHERE VentaId = ANY(?::int[])", [ventaIds]);
  // Ojo: config/db.js reescribe "<col> LIKE"; un "NOT LIKE" suelto lo rompe.
  const [movs] = await db.promise().query(
    `SELECT r.VentaId, r.TipoGastoGrupoId AS grupo, r.RegistroDiarioCajaMonto AS monto
       FROM registrodiariocaja r
      WHERE r.VentaId = ANY(?::int[]) AND r.TipoGastoId = 2
        AND NOT (r.RegistroDiarioCajaDetalle LIKE 'Cobro Crédito%')`,
    [ventaIds]
  );
  return cuentas.map((c) => {
    const venta = ventas.find((v) => Number(v.VentaId) === Number(c.VentaId));
    if (!venta) return { ...c, pagos: null, cobrado: null };
    const propios = movs.filter((m) => Number(m.VentaId) === Number(c.VentaId));
    // cobrado: el total de la venta. Puede no ser lo anotado (`total`): si el
    // carrito se cambió antes de cobrar, o si los combos se aplicaron después.
    return { ...c, pagos: resumirPagos(propios, venta.Total), cobrado: Number(venta.Total) };
  });
}

/**
 * Productos más usados en el local en los últimos `dias`, para anotarlos de un
 * toque: líneas vendidas en el POS más líneas vigentes de cuentas todavía
 * abiertas (las cobradas ya cuentan como venta). Mismos productos que ve el
 * catálogo del POS en ese local (los del local y los generales, LocalId 0).
 */
async function frecuentes({ localId, dias = 30, limite = 8 }) {
  const [rows] = await db.promise().query(
    `WITH usos AS (
       SELECT vp.ProductoId AS pid
         FROM ventaproducto vp JOIN venta v ON v.VentaId = vp.VentaId
        WHERE v.AlmacenId = ? AND v.VentaFecha >= CURRENT_DATE - ?::int
       UNION ALL
       SELECT i.ProductoId
         FROM cuentaabiertaitem i JOIN cuentaabierta c ON c.CuentaAbiertaId = i.CuentaAbiertaId
        WHERE c.LocalId = ? AND c.CuentaAbiertaEstado = 'A'
          AND i.CuentaAbiertaItemAnulado = 'N'
          AND i.CuentaAbiertaItemFecha >= CURRENT_DATE - ?::int
     )
     SELECT p.ProductoId, p.ProductoNombre, p.ProductoPrecioVenta, p.ProductoPrecioUnitario,
            p.ProductoServicio, COUNT(*)::int AS "Veces"
       FROM usos u JOIN producto p ON p.ProductoId = u.pid
      WHERE p.LocalId = ? OR p.LocalId = 0
      GROUP BY p.ProductoId, p.ProductoNombre, p.ProductoPrecioVenta, p.ProductoPrecioUnitario,
               p.ProductoServicio
      ORDER BY "Veces" DESC, p.ProductoNombre
      LIMIT ?`,
    [localId, dias, localId, dias, localId, limite]
  );
  return rows;
}

/** Una cuenta con todas sus líneas, también las quitadas (para revisar). */
async function obtener(cuentaId, local = null) {
  const [cuentas] = await db.promise().query(
    `${SQL_CUENTAS} WHERE c.CuentaAbiertaId = ?`,
    [cuentaId]
  );
  if (!cuentas[0]) throw fallo(404, "La cuenta no existe");
  verificarLocal(cuentas[0], local);
  const conLineas = await conItems(cuentas, { incluirAnulados: true });
  // Cerrada: también cómo se cobró, para el detalle (las abiertas no cambian).
  return (cuentas[0].CuentaAbiertaEstado === ESTADOS.ABIERTA ? conLineas : await conPagos(conLineas))[0];
}

async function validarCliente(conn, clienteId) {
  if (clienteId === null) return;
  const [rows] = await conn.query("SELECT ClienteId FROM clientes WHERE ClienteId = ?", [clienteId]);
  if (!rows[0]) throw fallo(400, "El cliente no existe");
}

async function crear({ nombre, clienteId = null, localId, usuarioId }) {
  return enTransaccion(async (conn) => {
    await validarCliente(conn, clienteId);
    const r = await conn.query(
      `INSERT INTO cuentaabierta (CuentaAbiertaNombre, ClienteId, LocalId, UsuarioId)
       VALUES (?, ?, ?, ?)`,
      [nombre, clienteId, localId, usuarioId]
    );
    return insertId(r);
  });
}

// conn.query devuelve [rows] y el adapter cuelga insertId del arreglo de filas.
const insertId = (r) => (Array.isArray(r) ? r[0]?.insertId ?? r.insertId : r.insertId);

async function actualizar(cuentaId, { nombre, clienteId, local = null }) {
  return enTransaccion(async (conn) => {
    await bloquearAbierta(conn, cuentaId, local);
    await validarCliente(conn, clienteId);
    await conn.query(
      "UPDATE cuentaabierta SET CuentaAbiertaNombre = ?, ClienteId = ? WHERE CuentaAbiertaId = ?",
      [nombre, clienteId, cuentaId]
    );
  });
}

async function agregarItem(cuentaId, { productoId, cantidad, precio, usuarioId, local = null }) {
  return enTransaccion(async (conn) => {
    await bloquearAbierta(conn, cuentaId, local);
    const [prods] = await conn.query(
      "SELECT ProductoId, ProductoPrecioUnitario, ProductoPrecioVenta FROM producto WHERE ProductoId = ?",
      [productoId]
    );
    if (!prods[0]) throw fallo(400, "El producto no existe");
    // Precio por unidad, como el POS (ProductoPrecioVenta es el de la caja).
    const sugerido =
      Number(prods[0].ProductoPrecioUnitario) || Number(prods[0].ProductoPrecioVenta) || 0;
    const precioFinal = precio === null ? sugerido : precio;
    const r = await conn.query(
      `INSERT INTO cuentaabiertaitem (CuentaAbiertaId, ProductoId, CuentaAbiertaItemCantidad,
          CuentaAbiertaItemPrecio, UsuarioId)
       VALUES (?, ?, ?, ?, ?)`,
      [cuentaId, productoId, cantidad, precioFinal, usuarioId]
    );
    return insertId(r);
  });
}

async function quitarItem(cuentaId, itemId, usuarioId, local = null) {
  return enTransaccion(async (conn) => {
    await bloquearAbierta(conn, cuentaId, local);
    const [rows] = await conn.query(
      `UPDATE cuentaabiertaitem
          SET CuentaAbiertaItemAnulado = 'S', CuentaAbiertaItemAnuladoFecha = NOW(),
              CuentaAbiertaItemAnuladoUsuario = ?
        WHERE CuentaAbiertaItemId = ? AND CuentaAbiertaId = ? AND CuentaAbiertaItemAnulado = 'N'
        RETURNING CuentaAbiertaItemId`,
      [usuarioId, itemId, cuentaId]
    );
    if (!rows[0]) throw fallo(404, "La línea no existe en esta cuenta o ya se quitó");
  });
}

async function anular(cuentaId, { motivo, usuarioId, local = null }) {
  return enTransaccion(async (conn) => {
    await bloquearAbierta(conn, cuentaId, local);
    await conn.query(
      `UPDATE cuentaabierta
          SET CuentaAbiertaEstado = 'X', CuentaAbiertaMotivo = ?,
              CuentaAbiertaCierre = NOW(), CuentaAbiertaUsuarioCierre = ?
        WHERE CuentaAbiertaId = ?`,
      [motivo, usuarioId, cuentaId]
    );
  });
}

/**
 * Primer paso del cobro, dentro de la transacción de /venta/confirmar y ANTES
 * de crear la venta: bloquea la cuenta (un segundo cobro simultáneo espera y
 * después la encuentra cerrada) y valida que se pueda cobrar así.
 *   credito         la venta va (en parte) a cuenta del cliente; exige un
 *                   cliente registrado para poder reclamarle la deuda.
 *   itemsCargados   ids de las líneas que el POS cargó al carrito. Si alguien
 *                   anotó o quitó algo desde entonces, se rechaza: si no, lo
 *                   anotado después quedaría en una cuenta cerrada sin cobrar.
 *   local           local del cajero (alcance, null = todos): como en el resto
 *                   de las operaciones, no cobra cuentas de otro local (403).
 */
async function prepararCobro(conn, cuentaId, { clienteId, localId, credito, itemsCargados, local = null }) {
  const c = await bloquearAbierta(conn, cuentaId, local);
  if (Number(c.LocalId) !== Number(localId)) {
    throw fallo(400, "La cuenta es de otro local");
  }
  const [vigentes] = await conn.query(
    `SELECT CuentaAbiertaItemId FROM cuentaabiertaitem
      WHERE CuentaAbiertaId = ? AND CuentaAbiertaItemAnulado = 'N'`,
    [cuentaId]
  );
  const actuales = vigentes.map((r) => Number(r.CuentaAbiertaItemId)).sort((a, b) => a - b);
  const cargadas = [...new Set(itemsCargados.map(Number))].sort((a, b) => a - b);
  if (actuales.length !== cargadas.length || actuales.some((id, i) => id !== cargadas[i])) {
    throw fallo(
      409,
      "La cuenta cambió desde que la cargaste (alguien anotó o quitó algo). " +
        "Volvé a Cuentas abiertas y cobrala de nuevo."
    );
  }
  if (credito && Number(clienteId) === CLIENTE_SIN_NOMBRE) {
    throw fallo(
      400,
      "Para pasar la cuenta a crédito elegí o registrá al cliente (no puede ser SIN NOMBRE)"
    );
  }
  return c;
}

/**
 * Segundo paso: con la venta ya creada en la misma transacción, la cuenta
 * queda cobrada (C) o pasada a crédito (R) y apunta a la venta.
 */
async function cerrarConVenta(conn, cuentaId, { ventaId, clienteId, credito, usuarioId }) {
  await conn.query(
    `UPDATE cuentaabierta
        SET CuentaAbiertaEstado = ?, VentaId = ?, ClienteId = ?,
            CuentaAbiertaCierre = NOW(), CuentaAbiertaUsuarioCierre = ?
      WHERE CuentaAbiertaId = ?`,
    [credito ? ESTADOS.CREDITO : ESTADOS.COBRADA, ventaId, clienteId, usuarioId, cuentaId]
  );
}

/**
 * Al anular la venta con la que se cobró (o se pasó a crédito) una cuenta, la
 * cuenta vuelve a quedar abierta con sus líneas, para cobrarla de nuevo. Se
 * llama dentro de la transacción de la anulación (anularVentaTx). El cliente
 * "SIN NOMBRE" que puso el cobro se quita; un cliente elegido se mantiene.
 * Devuelve los ids de las cuentas reabiertas.
 */
async function reabrirPorVentaAnulada(conn, ventaId) {
  const [rows] = await conn.query(
    `UPDATE cuentaabierta
        SET CuentaAbiertaEstado = ?, VentaId = NULL, ClienteId = NULLIF(ClienteId, ?),
            CuentaAbiertaCierre = NULL, CuentaAbiertaUsuarioCierre = NULL
      WHERE VentaId = ? AND CuentaAbiertaEstado IN (?, ?)
      RETURNING CuentaAbiertaId`,
    [ESTADOS.ABIERTA, CLIENTE_SIN_NOMBRE, ventaId, ESTADOS.COBRADA, ESTADOS.CREDITO]
  );
  return rows.map((r) => Number(r.CuentaAbiertaId));
}

module.exports = {
  ESTADOS,
  listar,
  turnos,
  ventasDirectas,
  obtener,
  crear,
  actualizar,
  agregarItem,
  quitarItem,
  anular,
  prepararCobro,
  frecuentes,
  alcanceDe,
  cerrarConVenta,
  reabrirPorVentaAnulada,
  bloquearAbierta,
};
