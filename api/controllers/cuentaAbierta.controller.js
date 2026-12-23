// Cuentas abiertas (el "cuaderno" de torneos). Ver models/cuentaAbierta.model.js.
//
// Local: el del usuario logueado. Un admin, o un usuario sin local asignado,
// puede indicar otro con localId (query o body).
const db = require("../config/db");
const Cuenta = require("../models/cuentaAbierta.model");
const { validarNombre, validarItem, validarMotivoAnulacion, validarDia } = require("../utils/cuentaAbierta");
const { sendError } = require("../utils/errors");

const ESTADOS_VALIDOS = Object.values(Cuenta.ESTADOS);

function responderError(res, e) {
  if (e && e.status && typeof e.message === "string") {
    return res.status(e.status).json({ success: false, message: e.message });
  }
  return sendError(res, e, 500);
}

const idPositivo = (v) => {
  const n = Number(v);
  // Tope del integer de Postgres (más grande, la base daría su propio error).
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};

async function localDe(req, pedido) {
  const [rows] = await db
    .promise()
    .query("SELECT LocalId FROM usuario WHERE UsuarioId = ?", [req.user.id]);
  const propio = Number(rows[0]?.LocalId) || 0;
  const esAdmin = req.user.isAdmin === "S";
  if (propio > 0 && !esAdmin) return propio;
  const otro = idPositivo(pedido);
  if (otro) return otro;
  if (propio > 0) return propio;
  throw { status: 400, message: "Indicá el local de la cuenta" };
}

/**
 * Local al que se limitan las operaciones por id: el del usuario si no es
 * admin; null (todos) para un admin o un usuario sin local asignado.
 */
function alcanceDe(req) {
  return Cuenta.alcanceDe(req.user);
}

/** ClienteId opcional: vacío → null; si viene, tiene que ser un id válido. */
function clienteOpcional(v) {
  if (v === undefined || v === null || v === "") return { clienteId: null };
  const id = idPositivo(v);
  return id ? { clienteId: id } : { error: "Cliente inválido" };
}

exports.listar = async (req, res) => {
  try {
    const localId = await localDe(req, req.query.localId);
    const estados = req.query.estado
      ? String(req.query.estado).split(",").map((s) => s.trim().toUpperCase())
      : [Cuenta.ESTADOS.ABIERTA];
    if (estados.some((e) => !ESTADOS_VALIDOS.includes(e))) {
      return res.status(400).json({ success: false, message: "Estado inválido" });
    }
    // fecha: sólo las que se cerraron ese día (historial de cerradas).
    let cierre = null;
    if (req.query.fecha !== undefined) {
      const f = validarDia(req.query.fecha);
      if (f.error) return res.status(400).json({ success: false, message: f.error });
      cierre = f.dia;
    }
    // turno: sólo las que se cerraron en ese turno de caja (id de su apertura).
    let turno = null;
    if (req.query.turno !== undefined) {
      turno = idPositivo(req.query.turno);
      if (!turno) return res.status(400).json({ success: false, message: "Turno inválido" });
      if (cierre) return res.status(400).json({ success: false, message: "Elegí el día o el turno, no los dos" });
    }
    const data = await Cuenta.listar({ localId, estados, cierre, turno });
    // Las cuentas no son todas las ventas del turno: las directas van aparte.
    if (turno) return res.json({ success: true, data, directas: await Cuenta.ventasDirectas({ localId, turno }) });
    res.json({ success: true, data });
  } catch (e) {
    responderError(res, e);
  }
};

/** Turnos de caja del local, para ver las cerradas de un turno. */
exports.turnos = async (req, res) => {
  try {
    const localId = await localDe(req, req.query.localId);
    res.json({ success: true, data: await Cuenta.turnos({ localId, usuarioId: req.user.id }) });
  } catch (e) {
    responderError(res, e);
  }
};

/** Productos más usados del local, para los botones de "Anotar". */
exports.frecuentes = async (req, res) => {
  try {
    const localId = await localDe(req, req.query.localId);
    res.json({ success: true, data: await Cuenta.frecuentes({ localId }) });
  } catch (e) {
    responderError(res, e);
  }
};

exports.obtener = async (req, res) => {
  try {
    const id = idPositivo(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: "Cuenta inválida" });
    res.json({ success: true, data: await Cuenta.obtener(id, await alcanceDe(req)) });
  } catch (e) {
    responderError(res, e);
  }
};

exports.crear = async (req, res) => {
  try {
    const n = validarNombre(req.body?.Nombre);
    if (n.error) return res.status(400).json({ success: false, message: n.error });
    const c = clienteOpcional(req.body?.ClienteId);
    if (c.error) return res.status(400).json({ success: false, message: c.error });
    const localId = await localDe(req, req.body?.LocalId);
    const id = await Cuenta.crear({
      nombre: n.nombre,
      clienteId: c.clienteId,
      localId,
      usuarioId: req.user.id,
    });
    res.status(201).json({ success: true, data: await Cuenta.obtener(id) });
  } catch (e) {
    responderError(res, e);
  }
};

exports.actualizar = async (req, res) => {
  try {
    const id = idPositivo(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: "Cuenta inválida" });
    const n = validarNombre(req.body?.Nombre);
    if (n.error) return res.status(400).json({ success: false, message: n.error });
    const c = clienteOpcional(req.body?.ClienteId);
    if (c.error) return res.status(400).json({ success: false, message: c.error });
    const local = await alcanceDe(req);
    await Cuenta.actualizar(id, { nombre: n.nombre, clienteId: c.clienteId, local });
    res.json({ success: true, data: await Cuenta.obtener(id) });
  } catch (e) {
    responderError(res, e);
  }
};

exports.agregarItem = async (req, res) => {
  try {
    const id = idPositivo(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: "Cuenta inválida" });
    const v = validarItem(req.body);
    if (v.error) return res.status(400).json({ success: false, message: v.error });
    const local = await alcanceDe(req);
    const itemId = await Cuenta.agregarItem(id, { ...v, usuarioId: req.user.id, local });
    // itemId: la línea que creó este pedido ("Deshacer" quita esa y no la
    // que otro cajero haya anotado al mismo tiempo).
    res.status(201).json({ success: true, data: await Cuenta.obtener(id), itemId: Number(itemId) });
  } catch (e) {
    responderError(res, e);
  }
};

exports.quitarItem = async (req, res) => {
  try {
    const id = idPositivo(req.params.id);
    const itemId = idPositivo(req.params.itemId);
    if (!id || !itemId) return res.status(400).json({ success: false, message: "Línea inválida" });
    const local = await alcanceDe(req);
    await Cuenta.quitarItem(id, itemId, req.user.id, local);
    res.json({ success: true, data: await Cuenta.obtener(id) });
  } catch (e) {
    responderError(res, e);
  }
};

exports.anular = async (req, res) => {
  try {
    const id = idPositivo(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: "Cuenta inválida" });
    const m = validarMotivoAnulacion(req.body?.Motivo);
    if (m.error) return res.status(400).json({ success: false, message: m.error });
    const local = await alcanceDe(req);
    await Cuenta.anular(id, { motivo: m.motivo, usuarioId: req.user.id, local });
    res.json({ success: true, data: await Cuenta.obtener(id) });
  } catch (e) {
    responderError(res, e);
  }
};
