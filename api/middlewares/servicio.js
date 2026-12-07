// Suspensión del servicio por falta de pago.
//
// Se controla con variables de entorno del servidor (no con la tabla
// configuracion, que los administradores del gimnasio pueden editar desde la
// pantalla de Configuración):
//
//   SERVICIO_CORTE_EN            Momento del corte, ISO con zona horaria.
//                                Ej: 2026-12-08T12:00:00-03:00 (Paraguay).
//   SERVICIO_AVISO_MENSAJE       (opcional) Texto del aviso antes del corte.
//   SERVICIO_SUSPENDIDO_MENSAJE  (opcional) Texto de la pantalla de bloqueo.
//
// Antes del corte el sistema funciona igual y el frontend muestra un aviso.
// Desde el corte la API responde 402 a todo, salvo login, asistencia (el
// mostrador y el kiosko siguen registrando entradas), la lista de socios que
// usa el buscador de Asistencia y el propio estado.
// Nunca se tocan los datos. Para reactivar: borrar SERVICIO_CORTE_EN del .env
// y reiniciar la API.

const AVISO_DEFAULT =
  "Hay una deuda pendiente por el servicio del sistema. Si no se regulariza, " +
  "el sistema se suspenderá en la fecha indicada (Asistencia seguirá funcionando).";
const SUSPENDIDO_DEFAULT =
  "El sistema está suspendido por falta de pago. Sólo Asistencia sigue " +
  "funcionando. Para reactivarlo, comuníquese con el proveedor del sistema.";

function fechaCorte(env) {
  const valor = (env.SERVICIO_CORTE_EN || "").trim();
  if (!valor) return null;
  const fecha = new Date(valor);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function estadoServicio(env = process.env, ahora = new Date()) {
  const corte = fechaCorte(env);
  if (!corte) return { estado: "ACTIVO", corteEn: null, mensaje: null };
  const suspendido = ahora.getTime() >= corte.getTime();
  return {
    estado: suspendido ? "SUSPENDIDO" : "AVISO",
    corteEn: corte.toISOString(),
    mensaje: suspendido
      ? env.SERVICIO_SUSPENDIDO_MENSAJE || SUSPENDIDO_DEFAULT
      : env.SERVICIO_AVISO_MENSAJE || AVISO_DEFAULT,
  };
}

// Rutas que siguen andando con el servicio suspendido. Se compara por
// segmento completo para que /api/asistenciaX no pase por /api/asistencia.
const PREFIJOS_PERMITIDOS = ["/api/asistencia", "/api/servicio/estado"];

function rutaPermitidaSuspendido(method, path) {
  if (method === "OPTIONS") return true; // preflight de CORS
  if (method === "POST" && path === "/api/usuarios/login") return true;
  // La pantalla Asistencia busca al socio en esta lista (sólo lectura).
  if (method === "GET" && path === "/api/clientes/all") return true;
  return PREFIJOS_PERMITIDOS.some(
    (p) => path === p || path.startsWith(p + "/")
  );
}

function crearBloqueoServicio({ env = process.env, ahora = () => new Date() } = {}) {
  return (req, res, next) => {
    const e = estadoServicio(env, ahora());
    if (e.estado !== "SUSPENDIDO" || rutaPermitidaSuspendido(req.method, req.path)) {
      return next();
    }
    return res.status(402).json({
      success: false,
      code: "SERVICIO_SUSPENDIDO",
      message: e.mensaje,
      corteEn: e.corteEn,
    });
  };
}

module.exports = {
  estadoServicio,
  rutaPermitidaSuspendido,
  crearBloqueoServicio,
  fechaCorte,
};
