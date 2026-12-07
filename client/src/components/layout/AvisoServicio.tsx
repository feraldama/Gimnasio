import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../contexts/useAuth";
import {
  EVENTO_SERVICIO_SUSPENDIDO,
  getEstadoServicio,
  type EstadoServicio,
} from "../../services/servicio.service";

// Aviso de deuda y bloqueo por falta de pago. El servidor decide el estado
// (SERVICIO_CORTE_EN); acá sólo se muestra:
//  - AVISO: franja roja fija con la fecha del corte y el tiempo que falta.
//  - SUSPENDIDO: pantalla de bloqueo en todo el sistema salvo Asistencia,
//    que sigue funcionando (la API también la deja pasar).

const RUTA_PERMITIDA = "/asistencia";
const REFRESCO_MS = 5 * 60 * 1000;

function formatearCorte(iso: string) {
  return new Date(iso).toLocaleString("es-PY", {
    timeZone: "America/Asuncion",
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function tiempoRestante(iso: string, ahora: number) {
  const ms = new Date(iso).getTime() - ahora;
  if (ms <= 0) return "";
  const min = Math.floor(ms / 60000);
  const h = Math.floor(min / 60);
  if (min < 1) return "falta menos de 1 min";
  return h > 0 ? `faltan ${h} h ${min % 60} min` : `faltan ${min} min`;
}

export default function AvisoServicio() {
  const [estado, setEstado] = useState<EstadoServicio | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());
  const location = useLocation();
  const navigate = useNavigate();
  const { logout } = useAuth();

  useEffect(() => {
    let vivo = true;
    const cargar = () =>
      getEstadoServicio()
        .then((e) => vivo && setEstado(e))
        .catch(() => {
          /* sin estado no se muestra nada; la API igual bloquea */
        });
    cargar();
    const refresco = setInterval(cargar, REFRESCO_MS);
    const alSuspender = (ev: Event) => {
      const d = (ev as CustomEvent).detail || {};
      setEstado({
        estado: "SUSPENDIDO",
        corteEn: d.corteEn ?? null,
        mensaje: d.message ?? null,
      });
    };
    window.addEventListener(EVENTO_SERVICIO_SUSPENDIDO, alSuspender);
    return () => {
      vivo = false;
      clearInterval(refresco);
      window.removeEventListener(EVENTO_SERVICIO_SUSPENDIDO, alSuspender);
    };
  }, []);

  // Reloj de la cuenta regresiva; al llegar la hora vuelve a consultar.
  useEffect(() => {
    if (estado?.estado !== "AVISO" || !estado.corteEn) return;
    const corte = new Date(estado.corteEn).getTime();
    const t = setInterval(() => {
      const n = Date.now();
      setAhora(n);
      if (n >= corte) {
        getEstadoServicio().then(setEstado).catch(() => {});
      }
    }, 30000);
    return () => clearInterval(t);
  }, [estado]);

  // El sidebar de escritorio es fixed con top fijo: se le avisa el alto de la
  // franja (CSS var) para que no tape la barra superior.
  const franjaRef = useRef<HTMLDivElement>(null);
  const hayFranja =
    estado?.estado === "AVISO" ||
    (estado?.estado === "SUSPENDIDO" && location.pathname === RUTA_PERMITIDA);
  useEffect(() => {
    const raiz = document.documentElement.style;
    const el = franjaRef.current;
    if (!hayFranja || !el) {
      raiz.removeProperty("--aviso-servicio-alto");
      return;
    }
    const medir = () =>
      raiz.setProperty("--aviso-servicio-alto", `${el.offsetHeight}px`);
    medir();
    const obs = new ResizeObserver(medir);
    obs.observe(el);
    return () => {
      obs.disconnect();
      raiz.removeProperty("--aviso-servicio-alto");
    };
  }, [hayFranja]);

  if (!estado || estado.estado === "ACTIVO") return null;

  if (estado.estado === "AVISO") {
    return (
      <div
        ref={franjaRef}
        role="alert"
        className="flex-shrink-0 bg-red-600 text-white text-sm px-4 py-2 text-center"
      >
        <strong>Aviso de deuda:</strong> {estado.mensaje}
        {estado.corteEn && (
          <>
            {" "}
            Fecha de suspensión: <strong>{formatearCorte(estado.corteEn)}</strong>
            {tiempoRestante(estado.corteEn, ahora) &&
              ` (${tiempoRestante(estado.corteEn, ahora)})`}
            .
          </>
        )}
      </div>
    );
  }

  if (location.pathname === RUTA_PERMITIDA) {
    return (
      <div
        ref={franjaRef}
        role="alert"
        className="flex-shrink-0 bg-red-700 text-white text-sm px-4 py-2 text-center"
      >
        Sistema suspendido por falta de pago. Sólo Asistencia está disponible.
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-gray-900/95 p-4">
      <div
        role="alertdialog"
        aria-labelledby="servicio-suspendido-titulo"
        className="max-w-lg w-full rounded-lg bg-white p-6 text-center shadow-xl"
      >
        <h2
          id="servicio-suspendido-titulo"
          className="text-2xl font-bold mb-3"
          // color inline: App.css fija el color de h1-h4 y pisa la clase.
          style={{ color: "#b91c1c" }}
        >
          Sistema suspendido
        </h2>
        <p className="text-gray-700 mb-6">{estado.mensaje}</p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <button
            type="button"
            onClick={() => navigate(RUTA_PERMITIDA)}
            className="rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700"
          >
            Ir a Asistencia
          </button>
          <button
            type="button"
            onClick={logout}
            className="rounded border border-gray-300 px-4 py-2 text-gray-700 hover:bg-gray-100"
          >
            Cerrar sesión
          </button>
        </div>
      </div>
    </div>
  );
}
