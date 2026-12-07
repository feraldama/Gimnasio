// Suspensión del servicio por falta de pago.
//
// Se controla con variables de entorno del servidor (no con la tabla
// configuracion, que los administradores del gimnasio pueden editar desde la
// pantalla de Configuración).
//
// Regla mensual (lo normal):
//   SERVICIO_PAGADO_HASTA  Último mes pagado, AAAA-MM. Ej: 2026-12. Al cobrar,
//                          avanzarlo un mes y reiniciar la API.
//   SERVICIO_VENCE_DIA     (opcional, 5) Día de vencimiento del mes siguiente.
//                          Desde el día siguiente a las 00:00 se muestra el aviso.
//   SERVICIO_CORTE_DIA     (opcional, 10) Día del corte.
//   SERVICIO_CORTE_HORA    (opcional, 12:00) Hora del corte, HH:MM.
//
// Corte puntual (prórroga o caso especial; si está, manda sobre la regla
// mensual, así que hay que borrarlo cuando ya no haga falta):
//   SERVICIO_CORTE_EN      Momento del corte, ISO con zona horaria.
//                          Ej: 2026-12-08T12:00:00-03:00.
//
// Textos:
//   SERVICIO_CONTACTO            (opcional) Teléfono que se agrega a los textos
//                                por defecto.
//   SERVICIO_AVISO_MENSAJE       (opcional) Reemplaza el texto del aviso.
//   SERVICIO_SUSPENDIDO_MENSAJE  (opcional) Reemplaza el texto del bloqueo.
//
// Antes del corte el sistema funciona igual y el frontend muestra un aviso.
// Desde el corte la API responde 402 a todo, salvo login, asistencia (el
// mostrador y el kiosko siguen registrando entradas), la lista de socios que
// usa el buscador de Asistencia y el propio estado. Nunca se tocan los datos.
// Un valor inválido se ignora (no corta) y se avisa en el arranque.

// Paraguay usa UTC-3 todo el año desde octubre de 2024.
const OFFSET_PY = "-03:00";

function textoDefault(base, contacto) {
  return contacto ? `${base} Consultas al ${contacto}.` : base;
}

function mensajes(env) {
  const contacto = (env.SERVICIO_CONTACTO || "").trim();
  return {
    aviso:
      env.SERVICIO_AVISO_MENSAJE ||
      textoDefault(
        "Hay una deuda pendiente por el servicio del sistema. Si no se " +
          "regulariza, el sistema se suspenderá en la fecha indicada " +
          "(Asistencia seguirá funcionando).",
        contacto
      ),
    suspendido:
      env.SERVICIO_SUSPENDIDO_MENSAJE ||
      textoDefault(
        "El sistema está suspendido por falta de pago. Sólo Asistencia sigue " +
          "funcionando. Para reactivarlo, comuníquese con el proveedor del sistema.",
        contacto
      ),
  };
}

function fechaCorte(env) {
  const valor = (env.SERVICIO_CORTE_EN || "").trim();
  if (!valor) return null;
  const fecha = new Date(valor);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function entero(valor, def, min, max) {
  const n = Number(String(valor ?? "").trim() || def);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

const dos = (n) => String(n).padStart(2, "0");

// Devuelve { avisoDesde, corte } (Date) del primer mes impago, o null si
// SERVICIO_PAGADO_HASTA falta o algún valor es inválido.
function calendarioMensual(env) {
  const m = /^(\d{4})-(\d{2})$/.exec((env.SERVICIO_PAGADO_HASTA || "").trim());
  if (!m) return null;
  const mesPagado = Number(m[2]);
  if (mesPagado < 1 || mesPagado > 12) return null;
  const venceDia = entero(env.SERVICIO_VENCE_DIA, 5, 1, 27);
  const corteDia = entero(env.SERVICIO_CORTE_DIA, 10, 1, 28);
  const hora = /^(\d{1,2}):(\d{2})$/.exec(
    (env.SERVICIO_CORTE_HORA || "12:00").trim()
  );
  if (!venceDia || !corteDia || !hora) return null;
  if (Number(hora[1]) > 23 || Number(hora[2]) > 59) return null;

  // Primer mes impago = el siguiente al pagado.
  let anio = Number(m[1]);
  let mes = mesPagado + 1;
  if (mes > 12) {
    mes = 1;
    anio += 1;
  }
  const base = `${anio}-${dos(mes)}`;
  const avisoDesde = new Date(`${base}-${dos(venceDia + 1)}T00:00:00${OFFSET_PY}`);
  const corte = new Date(
    `${base}-${dos(corteDia)}T${dos(hora[1])}:${hora[2]}:00${OFFSET_PY}`
  );
  return { avisoDesde, corte };
}

function estadoServicio(env = process.env, ahora = new Date()) {
  const activo = { estado: "ACTIVO", corteEn: null, mensaje: null };
  let corte = fechaCorte(env);
  if (!corte) {
    const cal = calendarioMensual(env);
    if (!cal || ahora.getTime() < cal.avisoDesde.getTime()) return activo;
    corte = cal.corte;
  }
  const textos = mensajes(env);
  const suspendido = ahora.getTime() >= corte.getTime();
  return {
    estado: suspendido ? "SUSPENDIDO" : "AVISO",
    corteEn: corte.toISOString(),
    mensaje: suspendido ? textos.suspendido : textos.aviso,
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
  calendarioMensual,
};
