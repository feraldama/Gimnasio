import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import Swal from "sweetalert2";
import {
  ArrowPathIcon,
  BanknotesIcon,
  ClipboardDocumentListIcon,
  ClockIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  PlusIcon,
  UserIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  PermissionDenied,
  TextInput,
} from "../../components/common/ui";
import { usePermiso } from "../../hooks/usePermiso";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useAuth } from "../../contexts/useAuth";
import { getProductosAll } from "../../services/productos.service";
import { getCombos } from "../../services/combos.service";
import { getLocales } from "../../services/locales.service";
import {
  abrirCuenta,
  anotarEnCuenta,
  anularCuenta,
  editarCuenta,
  getCuentaAbierta,
  getCuentasAbiertas,
  getCerradasDeTurno,
  getTurnosCuentas,
  getProductosFrecuentes,
  quitarDeCuenta,
  type ProductoFrecuente,
  type CobroCuentaState,
  type CuentaAbierta,
} from "../../services/cuentasAbiertas.service";
import { formatMiles } from "../../utils/utils";
import {
  buscarProductos,
  decidirCuenta,
  filtrarCuentas,
  normalizar,
  separarCantidad,
} from "../../utils/cuentasAbiertasBusqueda";
import { agruparLineas } from "../../utils/cuentasAbiertasLineas";
import {
  antiguedad,
  diaLocal,
  montoCerrada,
  ordenarPorAntiguedad,
  partesPago,
  resumenCerradas,
  resumenDiasAnteriores,
  sumarPagos,
  textoTurno,
  totalTurno,
  turnoInicial,
  type PagosCuenta,
  type TurnoCaja,
  type VentasDirectas,
} from "../../utils/cuentasAbiertasHistorial";

/**
 * Cuentas abiertas: el "cuaderno" de torneos en el sistema.
 *
 * En días con mucha gente se anota lo que cada uno consume ("Nino: 1 combo,
 * cancha 30 mil") y se cobra después. Anotar no mueve caja ni stock. "Cobrar"
 * lleva las líneas al POS, donde el cajero elige el medio de pago; "Pasar a su
 * cuenta" hace lo mismo para cargarlo como crédito del cliente. Al confirmar
 * en el POS la cuenta queda cerrada con esa venta.
 */

const REFRESCO_MS = 30000;
/** Local elegido por un usuario sin local asignado (admin), para la próxima vez. */
const CLAVE_LOCAL = "cuentasAbiertas.localId";

interface LocalOpcion {
  LocalId: number;
  LocalNombre: string;
}

interface ProductoCatalogo {
  ProductoId: number;
  ProductoCodigo?: string | null;
  ProductoNombre: string;
  ProductoPrecioVenta?: number | null;
  ProductoPrecioUnitario?: number | null;
  ProductoServicio?: number | null;
}

interface Combo {
  ComboId: number;
  ComboDescripcion: string;
  ProductoId: number;
  ComboCantidad: number;
  ComboPrecio: number;
}

/** Precio por unidad que usa el POS. */
/** Resultados de la búsqueda de Anotar que entran sin scroll. */
const MAX_RESULTADOS = 12;

const precioUnidad = (p: ProductoCatalogo) =>
  Number(p.ProductoPrecioUnitario || p.ProductoPrecioVenta || 0);

/** El turno elegido si está en la lista; si no, el inicial. */
const turnoDe = (ts: TurnoCaja[], id: number | null) => (ts.some((t) => t.id === id) ? id : turnoInicial(ts));

const hora = (f: string | null) => {
  if (!f) return "";
  const d = new Date(f);
  if (isNaN(d.getTime())) return String(f);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Link de texto con zona táctil de 32px (los de 12px eran difíciles de tocar). */
const LINK_TACTIL = "-mr-1 inline-flex min-h-8 items-center rounded px-1 text-sm text-brand-700 hover:bg-brand-50 hover:underline";

const mensaje = (e: unknown, def: string) => (e as { message?: string })?.message || def;

export default function CuentasAbiertasPage() {
  const puedeLeer = usePermiso("CUENTASABIERTAS", "leer");
  const puedeCrear = usePermiso("CUENTASABIERTAS", "crear");
  const puedeEditar = usePermiso("CUENTASABIERTAS", "editar");
  const puedeAnular = usePermiso("CUENTASABIERTAS", "eliminar");
  const puedeCobrar = usePermiso("NUEVAVENTA", "leer");
  const navigate = useNavigate();
  const { user } = useAuth();

  const [cuentas, setCuentas] = useState<CuentaAbierta[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Caja única: busca la cuenta y, si no existe, la abre con ese nombre.
  const [texto, setTexto] = useState("");
  const [abriendo, setAbriendo] = useState(false);
  const cajaRef = useRef<HTMLInputElement>(null);
  const [anotando, setAnotando] = useState<CuentaAbierta | null>(null);
  const [detalle, setDetalle] = useState<CuentaAbierta | null>(null);
  const [anulando, setAnulando] = useState<CuentaAbierta | null>(null);
  // "Cerradas": historial del día para revisar lo que se cobró o anuló.
  const [vista, setVista] = useState<"abiertas" | "cerradas">("abiertas");
  const yaCargoRef = useRef(false);
  // La caja toma el foco al entrar y al volver a "Abiertas" con el mouse;
  // no cuando se recorren las pestañas con las flechas (les robaría el foco).
  const enfocarCajaRef = useRef(true);
  useEffect(() => {
    if (vista === "abiertas" && enfocarCajaRef.current) cajaRef.current?.focus();
    enfocarCajaRef.current = true;
  }, [vista]);
  const tabsRef = useRef<HTMLDivElement>(null);
  /** Flechas izquierda/derecha en las pestañas (patrón de pestañas accesible). */
  const teclaEnPestanas = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const otra =
      e.key === "Home" ? "abiertas" : e.key === "End" ? "cerradas" : vista === "abiertas" ? "cerradas" : "abiertas";
    enfocarCajaRef.current = false;
    setVista(otra);
    tabsRef.current?.querySelector<HTMLButtonElement>(`[data-vista="${otra}"]`)?.focus();
  };
  // Un usuario sin local asignado (admin, local "TODOS") elige de qué local
  // ver y abrir cuentas; la API se lo exige. Los demás usan el suyo.
  const localPropio = Number(user?.LocalId) || 0;
  const [locales, setLocales] = useState<LocalOpcion[]>([]);
  // Para mostrar las líneas a precio de combo, igual que el total de la API.
  const [combos, setCombos] = useState<Combo[]>([]);
  useEffect(() => {
    getCombos(1, 200)
      .then((r: { data: Combo[] }) => setCombos(r.data || []))
      .catch(() => setCombos([]));
  }, []);
  const [localElegido, setLocalElegido] = useState(() => Number(localStorage.getItem(CLAVE_LOCAL)) || 0);
  const localId = localPropio || localElegido || null;

  // Catálogo para Anotar: se baja al entrar y se refresca de fondo al abrir
  // Anotar, así buscar no espera a la red. null = todavía no llegó.
  const [catalogo, setCatalogo] = useState<ProductoCatalogo[] | null>(null);
  const [errorCatalogo, setErrorCatalogo] = useState<string | null>(null);
  const pedidoCatalogo = useRef(0);
  const cargarCatalogo = useCallback(() => {
    if (!puedeLeer) return;
    const n = ++pedidoCatalogo.current;
    getProductosAll(localId ? { localIdOrZero: localId } : undefined)
      .then((r: { data: ProductoCatalogo[] }) => {
        if (n !== pedidoCatalogo.current) return;
        setCatalogo(r.data || []);
        setErrorCatalogo(null);
      })
      .catch((e: unknown) => {
        // Con un catálogo anterior se sigue buscando en ese.
        if (n === pedidoCatalogo.current) setErrorCatalogo(mensaje(e, "No se pudo cargar el catálogo"));
      });
  }, [localId, puedeLeer]);
  useEffect(() => {
    setCatalogo(null);
    cargarCatalogo();
  }, [cargarCatalogo]);
  const anotandoAbierto = !!anotando;
  useEffect(() => {
    if (anotandoAbierto) cargarCatalogo();
  }, [anotandoAbierto, cargarCatalogo]);

  useEffect(() => {
    if (localPropio || !puedeLeer) return;
    getLocales(1, 200)
      .then((r: { data?: LocalOpcion[] }) => {
        const ls = (r.data || [])
          .map((l) => ({ LocalId: Number(l.LocalId), LocalNombre: l.LocalNombre }))
          .filter((l) => l.LocalId > 0);
        setLocales(ls);
        setLocalElegido((actual) => (ls.some((l) => l.LocalId === actual) ? actual : ls[0]?.LocalId || 0));
        if (ls.length === 0) {
          setError("No hay locales cargados para elegir");
          setCargando(false);
        }
      })
      .catch((e) => {
        setError(mensaje(e, "No se pudieron cargar los locales"));
        setCargando(false);
      });
  }, [localPropio, puedeLeer]);

  const elegirLocal = (id: number) => {
    localStorage.setItem(CLAVE_LOCAL, String(id));
    yaCargoRef.current = false; // otro local: mostrar "Cargando…", no las del anterior
    setLocalElegido(id);
    setTexto("");
  };

  const verDetalle = async (id: number) => {
    try {
      setDetalle(await getCuentaAbierta(id));
    } catch (e) {
      Swal.fire({ icon: "error", title: "No se pudo abrir", text: mensaje(e, "") });
    }
  };

  const cargar = useCallback(async (silencioso = false) => {
    if (!localId) return; // sin local todavía (admin cargando la lista de locales)
    if (!silencioso) setCargando(true);
    try {
      setCuentas(await getCuentasAbiertas(undefined, undefined, localId));
      setError(null);
    } catch (e) {
      setError(mensaje(e, "No se pudieron cargar las cuentas"));
    } finally {
      setCargando(false);
    }
  }, [localId]);

  useEffect(() => {
    if (!puedeLeer || vista !== "abiertas") return;
    // La primera vez con "Cargando…"; al volver a la pestaña, sin parpadeo.
    cargar(yaCargoRef.current);
    yaCargoRef.current = true;
    // Otros cajeros pueden estar anotando: refresco periódico, sólo mientras
    // se ven las abiertas y la pestaña del navegador está a la vista.
    const t = setInterval(() => {
      if (!document.hidden) cargar(true);
    }, REFRESCO_MS);
    const alVolver = () => {
      if (!document.hidden) cargar(true);
    };
    document.addEventListener("visibilitychange", alVolver);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", alVolver);
    };
  }, [cargar, puedeLeer, vista]);

  /**
   * Reemplaza una cuenta en la lista con la versión que devolvió la API. Esa
   * versión trae también las líneas quitadas (para el detalle); la tarjeta,
   * como el listado, muestra sólo las vigentes.
   */
  const actualizar = (cuenta: CuentaAbierta) => {
    const c = { ...cuenta, items: cuenta.items.filter((i) => i.CuentaAbiertaItemAnulado === "N") };
    setCuentas((cs) =>
      c.CuentaAbiertaEstado === "A"
        ? cs.some((x) => x.CuentaAbiertaId === c.CuentaAbiertaId)
          ? cs.map((x) => (x.CuentaAbiertaId === c.CuentaAbiertaId ? c : x))
          : [...cs, c]
        : cs.filter((x) => x.CuentaAbiertaId !== c.CuentaAbiertaId),
    );
  };

  const abrir = async (nombre: string) => {
    if (!nombre || abriendo) return;
    const repetidas = cuentas.filter((c) => normalizar(c.CuentaAbiertaNombre.trim()) === normalizar(nombre));
    if (repetidas.length > 0) {
      const r = await Swal.fire({
        icon: "question",
        // titleText: el nombre lo escribió un usuario; no se interpreta como HTML.
        titleText: `Ya hay una cuenta "${repetidas[0].CuentaAbiertaNombre}"`,
        text: "¿Es otra persona? Para no confundirlas, conviene agregar algo al nombre (ej.: Nino pádel).",
        showCancelButton: true,
        confirmButtonText: "Abrir otra igual",
        cancelButtonText: "Volver",
        focusCancel: true,
      });
      if (!r.isConfirmed) return;
    }
    setAbriendo(true);
    try {
      const c = await abrirCuenta({ Nombre: nombre, LocalId: localId });
      actualizar(c);
      setTexto("");
      setAnotando(c);
    } catch (e) {
      Swal.fire({ icon: "error", title: "No se pudo abrir", text: mensaje(e, "") });
    } finally {
      setAbriendo(false);
    }
  };

  const quitar = async (c: CuentaAbierta, itemId: number, texto: string) => {
    const r = await Swal.fire({
      icon: "question",
      title: "¿Quitar esta línea?",
      text: `${texto} de la cuenta de ${c.CuentaAbiertaNombre}. Queda registrado quién la quitó.`,
      showCancelButton: true,
      confirmButtonText: "Quitar",
      cancelButtonText: "Volver",
    });
    if (!r.isConfirmed) return;
    try {
      actualizar(await quitarDeCuenta(c.CuentaAbiertaId, itemId));
    } catch (e) {
      Swal.fire({ icon: "error", title: "No se pudo quitar", text: mensaje(e, "") });
      cargar(true);
    }
  };

  const renombrar = async (c: CuentaAbierta) => {
    const r = await Swal.fire({
      title: "Cambiar nombre",
      input: "text",
      inputValue: c.CuentaAbiertaNombre,
      inputAttributes: { maxlength: "60" },
      showCancelButton: true,
      confirmButtonText: "Guardar",
      cancelButtonText: "Volver",
      inputValidator: (v) => (!v?.trim() ? "Escribí el nombre" : undefined),
    });
    if (!r.isConfirmed) return;
    try {
      actualizar(await editarCuenta(c.CuentaAbiertaId, { Nombre: r.value, ClienteId: c.ClienteId }));
    } catch (e) {
      Swal.fire({ icon: "error", title: "No se pudo guardar", text: mensaje(e, "") });
    }
  };

  const cobrar = (c: CuentaAbierta, credito: boolean) => {
    if (c.items.length === 0 || c.total <= 0) {
      Swal.fire({ icon: "info", title: "La cuenta está vacía", text: "Anotá algo antes de cobrar." });
      return;
    }
    const state: CobroCuentaState = { cuentaAbierta: c, credito };
    navigate("/ventas", { state });
  };

  // Las de días anteriores primero: son las que hay que reclamar.
  const visibles = filtrarCuentas(texto, ordenarPorAntiguedad(cuentas));
  const anteriores = resumenDiasAnteriores(cuentas);
  const decision = decidirCuenta(texto, cuentas);
  const nombreNuevo = texto.trim().replace(/\s+/g, " ");

  /** Enter en la caja: anotar en la cuenta que coincide, o abrir una nueva. */
  const enterEnCaja = () => {
    if (!puedeCrear) return;
    if (decision.tipo === "existente") setAnotando(decision.cuenta);
    else if (decision.tipo === "nueva") abrir(decision.nombre);
  };

  const cerrarAnotar = () => {
    setAnotando(null);
    setTexto("");
    setTimeout(() => cajaRef.current?.focus(), 0);
  };
  const totalGeneral = cuentas.reduce((a, c) => a + c.total, 0);

  if (!puedeLeer) return <PermissionDenied resource="las cuentas abiertas" />;

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-text-strong">Cuentas abiertas</h1>
          <p className="text-sm text-text-muted">
            {cuentas.length} {cuentas.length === 1 ? "cuenta" : "cuentas"} sin cobrar · Gs.{" "}
            <span className="font-num">{formatMiles(totalGeneral)}</span>
          </p>
          {vista === "abiertas" && anteriores.cantidad > 0 && (
            <p className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-warning-50 px-2 py-1 text-sm font-medium text-warning-700">
              <ClockIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {anteriores.cantidad} {anteriores.cantidad === 1 ? "cuenta" : "cuentas"} de días anteriores sin cobrar · Gs.{" "}
              <span className="font-num">{formatMiles(anteriores.total)}</span>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!localPropio && locales.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-text-muted">
              Local
              <select
                value={localElegido}
                onChange={(e) => elegirLocal(Number(e.target.value))}
                aria-label="Local de las cuentas"
                className="min-h-9 rounded-md border border-border bg-surface px-2 py-1 text-text"
              >
                {locales.map((l) => (
                  <option key={l.LocalId} value={l.LocalId}>
                    {l.LocalNombre}
                  </option>
                ))}
              </select>
            </label>
          )}
          {vista === "abiertas" && (
            <Button variant="ghost" leftIcon={ArrowPathIcon} onClick={() => cargar()} aria-label="Actualizar">
              Actualizar
            </Button>
          )}
        </div>
      </div>

      <div
        ref={tabsRef}
        role="tablist"
        aria-label="Ver cuentas"
        onKeyDown={teclaEnPestanas}
        className="flex gap-1 border-b border-border"
      >
        {(
          [
            ["abiertas", "Abiertas"],
            ["cerradas", "Cerradas"],
          ] as const
        ).map(([v, etiqueta]) => (
          <button
            key={v}
            type="button"
            role="tab"
            data-vista={v}
            aria-selected={vista === v}
            tabIndex={vista === v ? 0 : -1}
            onClick={() => setVista(v)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-sm font-medium ${
              vista === v ? "border-brand-600 text-brand-700" : "border-transparent text-text-muted hover:text-text"
            }`}
          >
            {etiqueta}
          </button>
        ))}
      </div>

      {vista === "cerradas" ? (
        <HistorialCerradas localId={localId} combos={combos} onDetalle={verDetalle} />
      ) : (
        <>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-[16rem] flex-1">
                <TextInput
                  ref={cajaRef}
                  leftIcon={MagnifyingGlassIcon}
                  placeholder={puedeCrear ? "Nombre o apodo: busca la cuenta o la abre (ej.: Nino)" : "Buscar cuenta…"}
                  value={texto}
                  maxLength={60}
                  onChange={(e) => setTexto(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      enterEnCaja();
                    } else if (e.key === "Escape") {
                      setTexto("");
                    }
                  }}
                  aria-label="Buscar o abrir cuenta"
                />
              </div>
              {puedeCrear && nombreNuevo && (
                <Button leftIcon={PlusIcon} loading={abriendo} onClick={() => abrir(nombreNuevo)}>
                  Abrir cuenta “{nombreNuevo}”
                </Button>
              )}
            </div>
            {puedeCrear && decision.tipo !== "vacia" && (
              <p className="text-xs text-text-muted" aria-live="polite">
                {decision.tipo === "existente"
                  ? `Enter: anotar en la cuenta de ${decision.cuenta.CuentaAbiertaNombre}`
                  : decision.tipo === "nueva"
                    ? `Enter: abrir la cuenta “${decision.nombre}”`
                    : `${decision.cantidad} cuentas coinciden: elegí la tarjeta o seguí escribiendo`}
              </p>
            )}
          </div>

          {cargando ? (
            <LoadingState message="Cargando cuentas…" />
          ) : error ? (
            <ErrorState message={error} onRetry={() => cargar()} />
          ) : visibles.length === 0 ? (
            <EmptyState
              icon={ClipboardDocumentListIcon}
              title={cuentas.length ? "Ninguna cuenta coincide" : "No hay cuentas abiertas"}
              description={
                cuentas.length ? undefined : "Escribí un nombre arriba y apretá Enter para abrir la cuenta y anotar."
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {visibles.map((c) => (
                <TarjetaCuenta
                  combos={combos}
                  key={c.CuentaAbiertaId}
                  cuenta={c}
                  puedeAnotar={puedeCrear}
                  puedeEditar={puedeEditar}
                  puedeAnular={puedeAnular}
                  puedeCobrar={puedeCobrar}
                  onAnotar={() => setAnotando(c)}
                  onQuitar={(itemId, texto) => quitar(c, itemId, texto)}
                  onRenombrar={() => renombrar(c)}
                  onDetalle={() => verDetalle(c.CuentaAbiertaId)}
                  onAnular={() => setAnulando(c)}
                  onCobrar={(credito) => cobrar(c, credito)}
                />
              ))}
            </div>
          )}
        </>
      )}

      {anotando && (
        <ModalAnotar
          cuenta={cuentas.find((x) => x.CuentaAbiertaId === anotando.CuentaAbiertaId) || anotando}
          localId={localId}
          catalogo={catalogo}
          errorCatalogo={errorCatalogo}
          combos={combos}
          puedeDeshacer={puedeEditar}
          puedeCobrar={puedeCobrar}
          onCobrar={(c, credito) => cobrar(c, credito)}
          onAnotado={actualizar}
          onClose={cerrarAnotar}
        />
      )}
      {detalle && <ModalDetalle cuenta={detalle} onClose={() => setDetalle(null)} />}
      {anulando && (
        <ModalAnular
          cuenta={anulando}
          onClose={() => setAnulando(null)}
          onAnulada={(c) => {
            actualizar(c);
            setAnulando(null);
          }}
        />
      )}
    </div>
  );
}

const ESTADO_CIERRE: Record<string, { texto: string; clase: string }> = {
  C: { texto: "Cobrada", clase: "bg-success-50 text-success-700" },
  R: { texto: "A su cuenta", clase: "bg-warning-50 text-warning-700" },
  X: { texto: "Anulada", clase: "bg-danger-50 text-danger-700" },
};

/**
 * Cuentas cerradas de un turno de caja o de un día (cobradas, pasadas a crédito o anuladas), para
 * revisar después qué se anotó, quién cerró y con qué venta. Sólo lectura.
 */
function HistorialCerradas({
  localId,
  combos,
  onDetalle,
}: {
  localId: number | null;
  combos: Combo[];
  onDetalle: (id: number) => void;
}) {
  const hoy = diaLocal();
  // Por turno: una noche que pasa de las 12 se ve entera, como el cierre de caja.
  const [modo, setModo] = useState<"turno" | "dia">("turno");
  const [turnos, setTurnos] = useState<TurnoCaja[]>([]);
  // null = no eligió: el inicial (turnoInicial).
  const [elegido, setElegido] = useState<number | null>(null);
  const [dia, setDia] = useState(hoy);
  const [cuentas, setCuentas] = useState<CuentaAbierta[]>([]);
  // Sólo por turno: lo vendido sin cuenta (por día, null).
  const [directas, setDirectas] = useState<VentasDirectas | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filtro, setFiltro] = useState("");

  // Sólo vale la última carga: al cambiar rápido de turno, una respuesta
  // atrasada mostraría las cuentas de otro turno.
  const ultimaCarga = useRef(0);
  const cargar = useCallback(async () => {
    if (!localId) return;
    const esta = ++ultimaCarga.current;
    setCargando(true);
    try {
      let lista: CuentaAbierta[] = [];
      let sinCuenta: VentasDirectas | null = null;
      if (modo === "dia") {
        lista = await getCuentasAbiertas(["C", "R", "X"], dia, localId);
      } else {
        const ts = await getTurnosCuentas(localId);
        // El elegido, si está en la lista (al cambiar de local, no).
        const id = turnoDe(ts, elegido);
        if (id) ({ cuentas: lista, directas: sinCuenta } = await getCerradasDeTurno(id, localId));
        if (esta !== ultimaCarga.current) return;
        setTurnos(ts);
      }
      if (esta !== ultimaCarga.current) return;
      setCuentas(lista);
      setDirectas(sinCuenta);
      setError(null);
    } catch (e) {
      if (esta === ultimaCarga.current) setError(mensaje(e, "No se pudieron cargar las cuentas"));
    } finally {
      if (esta === ultimaCarga.current) setCargando(false);
    }
  }, [modo, elegido, dia, localId]);

  useEffect(() => {
    cargar();
  }, [cargar]);

  const r = resumenCerradas(cuentas);
  const hayDirectas = directas !== null && directas.cantidad > 0;
  const delTurno = hayDirectas ? totalTurno(cuentas, directas) : null;
  const visibles = filtrarCuentas(filtro, cuentas);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div role="group" aria-label="Ver las cerradas" className="flex overflow-hidden rounded-md border border-border">
          {(
            [
              ["turno", "Por turno"],
              ["dia", "Por día"],
            ] as const
          ).map(([k, texto]) => (
            <button
              key={k}
              type="button"
              aria-pressed={modo === k}
              onClick={() => setModo(k)}
              className={`min-h-[2.5rem] px-3 text-sm font-medium ${
                modo === k ? "bg-brand-600 text-white" : "bg-surface text-text-muted hover:text-text"
              }`}
            >
              {texto}
            </button>
          ))}
        </div>
        {modo === "dia" ? (
          <input
            type="date"
            value={dia}
            max={hoy}
            onChange={(e) => e.target.value && setDia(e.target.value)}
            className="min-h-[2.5rem] rounded-md border border-border bg-surface px-2 text-text"
            aria-label="Día de cierre"
          />
        ) : (
          turnos.length > 0 && (
            <select
              value={turnoDe(turnos, elegido) ?? ""}
              onChange={(e) => setElegido(Number(e.target.value))}
              className="min-h-[2.5rem] max-w-full rounded-md border border-border bg-surface px-2 text-sm text-text"
              aria-label="Turno de caja"
            >
              {turnos.map((t) => (
                <option key={t.id} value={t.id}>
                  {textoTurno(t)}
                </option>
              ))}
            </select>
          )
        )}
        <div className="min-w-[14rem] flex-1">
          <TextInput
            leftIcon={MagnifyingGlassIcon}
            placeholder="Buscar por nombre o cliente…"
            value={filtro}
            onChange={(e) => setFiltro(e.target.value)}
            aria-label="Buscar cuenta cerrada"
          />
        </div>
        <Button variant="ghost" leftIcon={ArrowPathIcon} onClick={() => cargar()} aria-label="Actualizar cerradas">
          Actualizar
        </Button>
      </div>

      {!cargando && !error && (cuentas.length > 0 || hayDirectas) && (
        <div className="space-y-1 text-sm text-text-muted" aria-live="polite">
          <p>
            Cobradas: {r.cobradas.cantidad} · Gs. <span className="font-num">{formatMiles(r.cobradas.total)}</span>
            {" · "}A su cuenta: {r.credito.cantidad} · Gs.{" "}
            <span className="font-num">{formatMiles(r.credito.total)}</span>
            {" · "}Anuladas: {r.anuladas.cantidad}
            <FormasPago pagos={sumarPagos(cuentas)} />
          </p>
          {hayDirectas && delTurno && (
            <>
              <p>
                Ventas directas, sin cuenta: {directas.cantidad} · Gs.{" "}
                <span className="font-num">{formatMiles(directas.total)}</span>
                <FormasPago pagos={directas.pagos} />
              </p>
              <p className="font-medium text-text">
                Total de ventas del turno: Gs.{" "}
                <span className="font-num font-bold text-text-strong">{formatMiles(delTurno.total)}</span>
                <FormasPago pagos={delTurno.pagos} />
              </p>
            </>
          )}
        </div>
      )}

      {cargando ? (
        <LoadingState message="Cargando cuentas…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => cargar()} />
      ) : visibles.length === 0 ? (
        <EmptyState
          icon={ClipboardDocumentListIcon}
          title={
            cuentas.length
              ? "Ninguna cuenta coincide"
              : modo === "dia"
                ? "No se cerró ninguna cuenta ese día"
                : "No se cerró ninguna cuenta en este turno"
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visibles.map((c) => {
            const e = ESTADO_CIERRE[c.CuentaAbiertaEstado];
            return (
              <div key={c.CuentaAbiertaId} className="flex flex-col rounded-lg border border-border bg-surface shadow-sm">
                <div className="flex items-start justify-between gap-2 border-b border-border p-3">
                  <div className="min-w-0">
                    <div className="truncate text-lg font-semibold text-text-strong">{c.CuentaAbiertaNombre}</div>
                    {/* "SIN NOMBRE ..." es el cliente genérico del POS: no aporta. */}
                    {c.cliente_nombre && !normalizar(c.cliente_nombre).startsWith("sin nombre") && (
                      <div className="flex items-center gap-1 text-xs text-text-muted">
                        <UserIcon className="h-3 w-3" />
                        {c.cliente_nombre}
                      </div>
                    )}
                    <div className="text-xs text-text-muted">
                      Cerrada {hora(c.CuentaAbiertaCierre)} por {c.CuentaAbiertaUsuarioCierre || "?"}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${e?.clase ?? ""}`}>
                      {e?.texto ?? c.CuentaAbiertaEstado}
                    </span>
                    <div className="font-num text-xl font-bold text-text-strong">{formatMiles(montoCerrada(c))}</div>
                    {/* Se cobró distinto de lo anotado (carrito cambiado o combos aplicados después). */}
                    {c.cobrado != null && Number(c.cobrado) !== Number(c.total) && (
                      <div className="text-xs text-warning-700">
                        Anotado <span className="font-num">{formatMiles(c.total)}</span>
                      </div>
                    )}
                    <button
                      type="button"
                      className={LINK_TACTIL}
                      onClick={() => onDetalle(c.CuentaAbiertaId)}
                    >
                      Ver detalle
                    </button>
                  </div>
                </div>
                <ul className="flex-1 divide-y divide-border px-3">
                  {c.items.length === 0 && <li className="py-3 text-sm text-text-muted">Sin anotaciones.</li>}
                  {agruparLineas(c.items, combos).map((g) => (
                    <li key={g.ultimo.CuentaAbiertaItemId} className="flex justify-between gap-2 py-1.5 text-sm">
                      <span className="min-w-0 truncate text-text">
                        {g.cantidad} × {g.nombre}
                        {g.combo && <span className="ml-1 text-xs font-medium text-brand-700">(combo)</span>}
                      </span>
                      <span className="font-num text-text-muted">{formatMiles(g.total)}</span>
                    </li>
                  ))}
                </ul>
                <div className="border-t border-border p-3 text-xs text-text-muted">
                  <PagosTexto pagos={c.pagos} className="mb-1 block text-sm text-text" />
                  {c.VentaId ? `Venta N° ${c.VentaId}` : ""}
                  {c.CuentaAbiertaMotivo ? `Motivo: ${c.CuentaAbiertaMotivo}` : ""}
                  {` · abierta ${hora(c.CuentaAbiertaFecha)} por ${c.UsuarioId}`}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TarjetaCuenta({
  cuenta: c,
  combos,
  puedeAnotar,
  puedeEditar,
  puedeAnular,
  puedeCobrar,
  onAnotar,
  onQuitar,
  onRenombrar,
  onDetalle,
  onAnular,
  onCobrar,
}: {
  cuenta: CuentaAbierta;
  combos: Combo[];
  puedeAnotar: boolean;
  puedeEditar: boolean;
  puedeAnular: boolean;
  puedeCobrar: boolean;
  onAnotar: () => void;
  onQuitar: (itemId: number, texto: string) => void;
  onRenombrar: () => void;
  onDetalle: () => void;
  onAnular: () => void;
  onCobrar: (credito: boolean) => void;
}) {
  const vieja = antiguedad(c.CuentaAbiertaFecha);
  return (
    <div
      className={`flex flex-col rounded-lg border bg-surface shadow-sm ${vieja.texto ? "border-warning-500" : "border-border"}`}
    >
      <div className="flex items-start justify-between gap-2 border-b border-border p-3">
        <div className="min-w-0">
          <button
            type="button"
            className="group flex max-w-full items-center gap-1.5 text-left text-lg font-semibold text-text-strong disabled:cursor-default"
            onClick={onRenombrar}
            disabled={!puedeEditar}
            title={puedeEditar ? "Cambiar nombre" : undefined}
          >
            <span className="truncate group-enabled:group-hover:underline">{c.CuentaAbiertaNombre}</span>
            {puedeEditar && (
              <PencilSquareIcon className="h-4 w-4 shrink-0 text-text-muted group-hover:text-brand-700" aria-hidden="true" />
            )}
          </button>
          <div className="text-xs text-text-muted">
            {c.cliente_nombre && (
              <span className="mr-2 inline-flex items-center gap-1">
                <UserIcon className="h-3 w-3" />
                {c.cliente_nombre}
              </span>
            )}
            Abierta {hora(c.CuentaAbiertaFecha)} por {c.UsuarioId}
          </div>
          {vieja.texto && (
            <span className="mt-1 inline-flex items-center gap-1 rounded bg-warning-50 px-1.5 py-0.5 text-xs font-semibold text-warning-700">
              <ClockIcon className="h-3.5 w-3.5" aria-hidden="true" />
              {vieja.texto}
            </span>
          )}
        </div>
        <div className="text-right">
          <div className="font-num text-xl font-bold text-text-strong">{formatMiles(c.total)}</div>
          <button type="button" className={LINK_TACTIL} onClick={onDetalle}>
            Ver detalle
          </button>
        </div>
      </div>

      <ul className="flex-1 divide-y divide-border px-3">
        {c.items.length === 0 && <li className="py-3 text-sm text-text-muted">Sin anotaciones todavía.</li>}
        {/* Mismo producto y precio, en una línea ("4 × MUNICH"); el detalle
            muestra cada anotación. La ✕ quita la última anotación del grupo. */}
        {agruparLineas(c.items, combos).map((g) => {
          const i = g.ultimo;
          const texto = `${g.cantidad} × ${g.nombre}`;
          const textoUltima = `${i.CuentaAbiertaItemCantidad} × ${g.nombre}`;
          const titulo =
            g.itemIds.length > 1
              ? `${g.itemIds.length} anotaciones · la última: ${i.UsuarioId} · ${hora(i.CuentaAbiertaItemFecha)}`
              : `Anotó ${i.UsuarioId} · ${hora(i.CuentaAbiertaItemFecha)}`;
          return (
            <li key={i.CuentaAbiertaItemId} className="flex items-center justify-between gap-2 py-1.5 text-sm">
              <span className="min-w-0 truncate text-text" title={titulo}>
                {texto}
                {g.combo && <span className="ml-1 text-xs font-medium text-brand-700">(combo)</span>}
              </span>
              <span className="flex items-center gap-1">
                <span className="font-num text-text-muted">{formatMiles(g.total)}</span>
                {puedeEditar && (
                  <button
                    type="button"
                    onClick={() => onQuitar(i.CuentaAbiertaItemId, textoUltima)}
                    className="-my-1.5 rounded p-1.5 text-text-muted hover:bg-danger-50 hover:text-danger-700"
                    aria-label={g.itemIds.length > 1 ? `Quitar la última anotación: ${textoUltima}` : `Quitar ${texto}`}
                    title={g.itemIds.length > 1 ? `Quitar la última anotación (${textoUltima})` : undefined}
                  >
                    <XMarkIcon className="h-5 w-5" />
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>

      <div className="space-y-2 border-t border-border p-3">
        {puedeAnotar && (
          <Button fullWidth variant="outline" leftIcon={PlusIcon} onClick={onAnotar}>
            Anotar
          </Button>
        )}
        {puedeCobrar && (
          <div className="grid grid-cols-2 gap-2">
            <Button variant="success" leftIcon={BanknotesIcon} onClick={() => onCobrar(false)}>
              Cobrar
            </Button>
            <Button variant="secondary" onClick={() => onCobrar(true)}>
              Pasar a su cuenta
            </Button>
          </div>
        )}
        {puedeAnular && (
          <button
            type="button"
            onClick={onAnular}
            className="min-h-8 w-full rounded text-center text-sm text-danger-700 hover:bg-danger-50 hover:underline"
          >
            Anular cuenta
          </button>
        )}
      </div>
    </div>
  );
}

function Modal({
  titulo,
  onClose,
  bloqueado = false,
  children,
  ancho = "max-w-lg",
}: {
  titulo: string;
  onClose: () => void;
  bloqueado?: boolean;
  children: ReactNode;
  ancho?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(true, ref);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !bloqueado) onClose();
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [bloqueado, onClose]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !bloqueado) onClose();
      }}
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cuentas-modal-titulo"
        className={`max-h-[90vh] w-full ${ancho} overflow-y-auto rounded-lg bg-surface shadow-xl`}
      >
        <div className="flex items-center justify-between border-b border-border p-5">
          <h2 id="cuentas-modal-titulo" className="text-lg font-semibold text-text-strong">
            {titulo}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={bloqueado}
            className="rounded p-1 text-text-muted hover:bg-surface-sunken"
            aria-label="Cerrar"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>
        <div className="space-y-4 p-5">{children}</div>
      </div>
    </div>
  );
}

/**
 * Anotar en una cuenta: buscar producto (o tocar un combo), cantidad y precio.
 * Queda abierto para anotar varias cosas seguidas.
 */
function ModalAnotar({
  cuenta,
  localId,
  catalogo: catalogoCargado,
  errorCatalogo,
  combos,
  puedeDeshacer,
  puedeCobrar,
  onCobrar,
  onAnotado,
  onClose,
}: {
  cuenta: CuentaAbierta;
  localId: number | null;
  catalogo: ProductoCatalogo[] | null;
  errorCatalogo: string | null;
  combos: Combo[];
  puedeDeshacer: boolean;
  puedeCobrar: boolean;
  onCobrar: (c: CuentaAbierta, credito: boolean) => void;
  onAnotado: (c: CuentaAbierta) => void;
  onClose: () => void;
}) {
  const catalogo = useMemo(() => catalogoCargado || [], [catalogoCargado]);
  const [frecuentes, setFrecuentes] = useState<ProductoFrecuente[]>([]);
  const [busqueda, setBusqueda] = useState("");
  const [elegido, setElegido] = useState<ProductoCatalogo | null>(null);
  const [cantidad, setCantidad] = useState("1");
  const [precio, setPrecio] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ultimo, setUltimo] = useState<string | null>(null);
  // Línea recién anotada, para "Deshacer" sin buscarla en la tarjeta.
  const [ultimoItemId, setUltimoItemId] = useState<number | null>(null);
  const [deshecho, setDeshecho] = useState<string | null>(null);
  const buscarRef = useRef<HTMLInputElement>(null);
  const precioRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Sin los botones se sigue anotando por búsqueda: un error no se muestra.
    getProductosFrecuentes(localId)
      .then(setFrecuentes)
      .catch(() => setFrecuentes([]));
  }, [localId]);

  useEffect(() => {
    buscarRef.current?.focus();
  }, []);

  // "3 agua" / "agua x3": la cantidad viene en la búsqueda. Sólo "3": es la
  // cantidad para el próximo botón de "Más usados".
  const nombres = useMemo(() => catalogo.map((p) => p.ProductoNombre), [catalogo]);
  const { cantidad: cantidadBuscada, termino } = separarCantidad(busqueda, nombres);
  // Se piden 13 para saber si hay más de los 12 que se muestran.
  const encontrados = useMemo(
    () => buscarProductos(termino, catalogo, { max: MAX_RESULTADOS + 1, primero: frecuentes.map((f) => f.ProductoId) }),
    [catalogo, termino, frecuentes],
  );
  const sugeridos = encontrados.slice(0, MAX_RESULTADOS);
  const hayMas = encontrados.length > MAX_RESULTADOS;
  // Resultado marcado con las flechas; Enter lo anota.
  const [activo, setActivo] = useState(0);
  useEffect(() => setActivo(0), [termino]);

  const elegir = (p: ProductoCatalogo, cant = 1) => {
    setElegido(p);
    setCantidad(String(cant));
    // Servicio (cancha, lavado): sin precio sugerido si es 0, se tipea.
    const sugerido = precioUnidad(p);
    setPrecio(sugerido ? String(sugerido) : "");
    setBusqueda("");
    setError(null);
    setTimeout(() => precioRef.current?.focus(), 0);
  };

  // `escrito`: lo que había en la búsqueda; si falla vuelve a la caja.
  const enviar = async (
    body: { ProductoId: number; Cantidad: number; Precio: number },
    texto: string,
    escrito = "",
  ) => {
    setEnviando(true);
    setError(null);
    try {
      const { cuenta: c, itemId } = await anotarEnCuenta(cuenta.CuentaAbiertaId, body);
      onAnotado(c);
      setUltimoItemId(itemId);
      setDeshecho(null);
      setUltimo(texto);
      setElegido(null);
      setCantidad("1");
      setPrecio("");
      setTimeout(() => buscarRef.current?.focus(), 0);
    } catch (e) {
      setError(mensaje(e, "No se pudo anotar"));
      // Sólo si no se empezó a escribir otra cosa mientras tanto.
      if (escrito) setBusqueda((actual) => actual || escrito);
    } finally {
      setEnviando(false);
    }
  };

  const cant = Number(cantidad);
  const prec = Number(precio);
  const valido =
    !!elegido && Number.isInteger(cant) && cant >= 1 && cant <= 999 && precio !== "" && Number.isInteger(prec) && prec > 0;

  const anotarElegido = () => {
    if (!elegido || !valido) return;
    enviar(
      { ProductoId: elegido.ProductoId, Cantidad: cant, Precio: prec },
      `${cant} × ${elegido.ProductoNombre}`,
    );
  };

  /** Quita lo recién anotado (queda registrado quién lo quitó). */
  const deshacer = async () => {
    if (!ultimoItemId || !ultimo) return;
    setEnviando(true);
    setError(null);
    try {
      onAnotado(await quitarDeCuenta(cuenta.CuentaAbiertaId, ultimoItemId));
      setDeshecho(ultimo);
      setUltimo(null);
      setUltimoItemId(null);
      setTimeout(() => buscarRef.current?.focus(), 0);
    } catch (e) {
      setError(mensaje(e, "No se pudo deshacer"));
    } finally {
      setEnviando(false);
    }
  };

  // Un toque anota al precio del producto. Sin precio o servicio (cancha)
  // pide el monto.
  const anotarProducto = (p: ProductoCatalogo, n: number) => {
    const precioP = precioUnidad(p);
    const escrito = busqueda;
    setBusqueda("");
    if (precioP > 0 && Number(p.ProductoServicio) !== 1) {
      enviar({ ProductoId: p.ProductoId, Cantidad: n, Precio: precioP }, `${n} × ${p.ProductoNombre}`, escrito);
    } else {
      elegir(p, n);
    }
  };

  // Botón de "Más usados": la cantidad, si se escribió sólo un número antes.
  const tocarFrecuente = (f: ProductoFrecuente) =>
    anotarProducto(f, !termino && cantidadBuscada ? cantidadBuscada : 1);

  // Un combo se anota como su producto, en la cantidad del combo y al precio
  // del combo repartido por unidad (2 Munich a 15.000 → 2 × 7.500).
  const anotarCombo = (k: Combo) => {
    const cantidadCombo = Number(k.ComboCantidad) || 1;
    const unit = Math.round(Number(k.ComboPrecio) / cantidadCombo);
    enviar(
      { ProductoId: Number(k.ProductoId), Cantidad: cantidadCombo, Precio: unit },
      `1 × ${k.ComboDescripcion}`,
    );
  };

  return (
    <Modal titulo={`Anotar en la cuenta de ${cuenta.CuentaAbiertaNombre}`} onClose={onClose} bloqueado={enviando} ancho="max-w-xl">
      {!elegido ? (
        <div>
          <TextInput
            ref={buscarRef}
            leftIcon={MagnifyingGlassIcon}
            placeholder="Buscar producto (ej.: cancha, grip, agua)…"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && sugeridos.length) {
                e.preventDefault();
                setActivo((a) => Math.min(a + 1, sugeridos.length - 1));
              } else if (e.key === "ArrowUp" && sugeridos.length) {
                e.preventDefault();
                setActivo((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter" && sugeridos[activo] && !enviando) {
                e.preventDefault();
                anotarProducto(sugeridos[activo], cantidadBuscada ?? 1);
              } else if (e.key === "Escape" && busqueda) {
                e.preventDefault();
                e.stopPropagation();
                setBusqueda("");
              }
            }}
            role="combobox"
            aria-expanded={sugeridos.length > 0}
            aria-controls="anotar-resultados"
            aria-activedescendant={sugeridos[activo] ? `anotar-resultado-${sugeridos[activo].ProductoId}` : undefined}
            aria-label="Buscar producto"
          />
          {/* Con un catálogo anterior se sigue buscando en ese: sin aviso. */}
          {errorCatalogo && catalogoCargado === null && <p className="mt-1 text-sm text-danger-700">{errorCatalogo}</p>}
          <p className="mt-1 text-xs text-text-muted">
            {cantidadBuscada
              ? termino
                ? `Cantidad: ${cantidadBuscada} · tocá el producto o Enter para anotar`
                : `Cantidad: ${cantidadBuscada} · tocá un producto de abajo o buscalo`
              : termino
                ? "Tocá el producto o Enter para anotar · ↑ ↓ para elegir"
                : "“3 agua” anota 3 de una vez"}
          </p>
        </div>
      ) : null}

      {!elegido && termino ? (
        sugeridos.length > 0 ? (
          <>
          <ul id="anotar-resultados" role="listbox" aria-label="Productos encontrados" className="divide-y divide-border rounded-md border border-border">
            {sugeridos.map((p, i) => {
              const conPrecio = precioUnidad(p) > 0 && Number(p.ProductoServicio) !== 1;
              return (
                <li
                  key={p.ProductoId}
                  id={`anotar-resultado-${p.ProductoId}`}
                  role="option"
                  aria-selected={i === activo}
                  className={`flex items-stretch ${i === activo ? "bg-brand-50" : ""}`}
                >
                  <button
                    type="button"
                    disabled={enviando}
                    onClick={() => anotarProducto(p, cantidadBuscada ?? 1)}
                    className="flex min-h-11 flex-1 items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-surface-sunken disabled:opacity-50"
                  >
                    <span className="text-text">{p.ProductoNombre}</span>
                    <span className="whitespace-nowrap font-num text-text-muted">
                      {conPrecio ? formatMiles(precioUnidad(p)) : "precio a mano"}
                    </span>
                  </button>
                  {conPrecio && (
                    <button
                      type="button"
                      disabled={enviando}
                      onClick={() => elegir(p, cantidadBuscada ?? 1)}
                      className="whitespace-nowrap border-l border-border px-3 text-xs font-medium text-brand-700 hover:bg-brand-50 hover:underline disabled:opacity-50"
                    >
                      Otro precio
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {hayMas && <p className="mt-1 text-xs text-text-muted">Hay más: seguí escribiendo para encontrarlo.</p>}
          </>
        ) : (
          <p className="text-sm text-text-muted" role="status">
            {catalogoCargado === null
              ? errorCatalogo
                ? ""
                : "Cargando productos…"
              : `No hay productos con “${termino}”.`}
          </p>
        )
      ) : (
        <>
      {combos.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {combos.map((k) => (
            <Button key={k.ComboId} size="sm" variant="outline" disabled={enviando} onClick={() => anotarCombo(k)}>
              {k.ComboDescripcion} · {formatMiles(k.ComboPrecio)}
            </Button>
          ))}
        </div>
      )}

      {frecuentes.length > 0 && !elegido && (
        <div>
          <p className="mb-1 text-xs font-medium text-text-muted">Más usados</p>
          <div className="flex flex-wrap gap-2">
            {frecuentes.map((f) => (
              <Button
                key={f.ProductoId}
                size="sm"
                variant="outline"
                disabled={enviando}
                onClick={() => tocarFrecuente(f)}
                title={f.ProductoNombre}
                className="min-h-11 text-left sm:min-h-9"
              >
                <span className="line-clamp-2 max-w-[13rem] whitespace-normal leading-tight">{f.ProductoNombre}</span>
                <span className="font-num text-text-muted">
                  {precioUnidad(f) && Number(f.ProductoServicio) !== 1 ? formatMiles(precioUnidad(f)) : "a mano"}
                </span>
              </Button>
            ))}
          </div>
        </div>
      )}
        </>
      )}

      {elegido && (
        <form
          className="space-y-3 rounded-md bg-surface-sunken p-3"
          onSubmit={(e) => {
            e.preventDefault();
            anotarElegido();
          }}
        >
          <div className="flex items-center justify-between">
            <span className="font-medium text-text-strong">{elegido.ProductoNombre}</span>
            <button type="button" className="text-xs text-brand-700 hover:underline" onClick={() => setElegido(null)}>
              Cambiar producto
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-medium text-text">
              Cantidad
              <input
                type="number"
                min={1}
                max={999}
                step={1}
                value={cantidad}
                onChange={(e) => setCantidad(e.target.value)}
                className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-sm font-medium text-text">
              Precio por unidad (Gs.)
              <input
                ref={precioRef}
                type="number"
                min={1}
                step={1}
                value={precio}
                placeholder="Monto"
                onChange={(e) => setPrecio(e.target.value)}
                className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm font-num"
              />
            </label>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-text-muted">
              Total: <span className="font-num font-semibold text-text-strong">{valido ? formatMiles(cant * prec) : "—"}</span>
            </span>
            <Button type="submit" leftIcon={PlusIcon} loading={enviando} disabled={!valido}>
              Anotar
            </Button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      )}
      {ultimo && !error && (
        <p className="flex items-center gap-2 text-sm text-success-700">
          <span role="status">Anotado: {ultimo}</span>
          {puedeDeshacer && ultimoItemId && (
            <button
              type="button"
              className="min-h-8 rounded px-2 text-sm font-medium text-brand-700 hover:bg-brand-50 hover:underline disabled:opacity-50"
              onClick={deshacer}
              disabled={enviando}
            >
              Deshacer
            </button>
          )}
        </p>
      )}
      {deshecho && !ultimo && !error && (
        <p role="status" className="text-sm text-text-muted">
          Quitado: {deshecho}
        </p>
      )}

      <div className="flex flex-col gap-2 border-t border-border pt-3 text-sm sm:flex-row sm:items-center sm:justify-between">
        <span className="whitespace-nowrap text-text-muted">
          {cuenta.items.length} {cuenta.items.length === 1 ? "línea" : "líneas"} · total{" "}
          <span className="font-num font-semibold text-text-strong">Gs. {formatMiles(cuenta.total)}</span>
        </span>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {puedeCobrar && cuenta.total > 0 && (
            <>
              <Button size="sm" variant="secondary" disabled={enviando} onClick={() => onCobrar(cuenta, true)}>
                Pasar a su cuenta
              </Button>
              <Button size="sm" variant="success" leftIcon={BanknotesIcon} disabled={enviando} onClick={() => onCobrar(cuenta, false)}>
                Cobrar
              </Button>
            </>
          )}
          <Button variant="ghost" onClick={onClose} disabled={enviando}>
            Listo
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const ESTADO_TEXTO: Record<string, string> = {
  A: "Abierta",
  C: "Cobrada",
  R: "Pasada a crédito",
  X: "Anulada",
};

/** Todo lo anotado, también lo quitado, con quién y cuándo. */
/** Renglón "Por forma de pago: Efectivo Gs. 10.000 · ..." de un resumen; nada si no entró plata. */
function FormasPago({ pagos }: { pagos: PagosCuenta }) {
  const formas = partesPago(pagos);
  if (formas.length === 0) return null;
  return (
    <>
      <br />
      Por forma de pago:{" "}
      {formas.map((x, i) => (
        <span key={x.forma}>
          {i > 0 && " · "}
          {x.forma} Gs. <span className="font-num font-medium text-text-strong">{formatMiles(x.monto)}</span>
        </span>
      ))}
    </>
  );
}

/** "Efectivo 10.000 · Transferencia 88.000": cómo se cobró una cuenta cerrada. */
function PagosTexto({ pagos, prefijo = "", className }: { pagos?: PagosCuenta | null; prefijo?: string; className?: string }) {
  const partes = partesPago(pagos);
  if (partes.length === 0) return null;
  return (
    <span className={className}>
      {prefijo}
      {partes.map((x, i) => (
        <span key={x.forma}>
          {i > 0 && " · "}
          {x.forma} <span className="font-num font-medium text-text-strong">{formatMiles(x.monto)}</span>
        </span>
      ))}
    </span>
  );
}

function ModalDetalle({ cuenta: c, onClose }: { cuenta: CuentaAbierta; onClose: () => void }) {
  return (
    <Modal titulo={`Cuenta de ${c.CuentaAbiertaNombre}`} onClose={onClose} ancho="max-w-2xl">
      <div className="text-sm text-text-muted">
        {ESTADO_TEXTO[c.CuentaAbiertaEstado]} · abierta {hora(c.CuentaAbiertaFecha)} por {c.UsuarioId}
        {c.cliente_nombre ? ` · cliente ${c.cliente_nombre}` : ""}
        {c.VentaId ? ` · venta N° ${c.VentaId}` : ""}
        {c.CuentaAbiertaMotivo ? ` · motivo: ${c.CuentaAbiertaMotivo}` : ""}
        {c.CuentaAbiertaCierre
          ? ` · cerrada ${hora(c.CuentaAbiertaCierre)} por ${c.CuentaAbiertaUsuarioCierre || "?"}`
          : ""}
      </div>
      <PagosTexto pagos={c.pagos} prefijo="Cobro: " className="block text-sm text-text" />
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-text-muted">
            <th className="py-1">Producto</th>
            <th className="py-1 text-right">Total</th>
            <th className="py-1 pl-4">Anotó</th>
          </tr>
        </thead>
        <tbody>
          {c.items.map((i) => {
            const quitado = i.CuentaAbiertaItemAnulado === "S";
            return (
              <tr key={i.CuentaAbiertaItemId} className="border-t border-border align-top">
                <td className={`py-1.5 ${quitado ? "text-text-muted line-through" : "text-text"}`}>
                  {i.CuentaAbiertaItemCantidad} × {i.ProductoNombre || `Producto ${i.ProductoId}`}
                  <div className="font-num text-xs text-text-muted no-underline">
                    {formatMiles(i.CuentaAbiertaItemPrecio)} c/u
                  </div>
                </td>
                <td className={`py-1.5 text-right font-num ${quitado ? "text-text-muted line-through" : ""}`}>
                  {formatMiles(i.CuentaAbiertaItemCantidad * i.CuentaAbiertaItemPrecio)}
                </td>
                <td className="py-1.5 pl-4 text-xs text-text-muted">
                  {i.UsuarioId} · {hora(i.CuentaAbiertaItemFecha)}
                  {quitado && (
                    <div className="text-danger-700">
                      Quitó {i.CuentaAbiertaItemAnuladoUsuario} · {hora(i.CuentaAbiertaItemAnuladoFecha)}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="text-right text-sm">
        Total: <span className="font-num font-semibold text-text-strong">Gs. {formatMiles(c.total)}</span>
        {c.cobrado != null && Number(c.cobrado) !== Number(c.total) && (
          <span className="text-warning-700">
            {" · "}se cobró <span className="font-num font-semibold">Gs. {formatMiles(c.cobrado)}</span>
          </span>
        )}
      </div>
    </Modal>
  );
}

function ModalAnular({
  cuenta: c,
  onClose,
  onAnulada,
}: {
  cuenta: CuentaAbierta;
  onClose: () => void;
  onAnulada: (c: CuentaAbierta) => void;
}) {
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valido = motivo.trim().length >= 3;

  const anular = async () => {
    setEnviando(true);
    setError(null);
    try {
      onAnulada(await anularCuenta(c.CuentaAbiertaId, motivo));
    } catch (e) {
      setError(mensaje(e, "No se pudo anular"));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Modal titulo={`Anular la cuenta de ${c.CuentaAbiertaNombre}`} onClose={onClose} bloqueado={enviando}>
      <p className="text-sm text-text-muted">
        Para una cuenta cargada por error. No se cobra nada y queda en el historial con el motivo. Total anotado: Gs.{" "}
        <span className="font-num">{formatMiles(c.total)}</span>.
      </p>
      <label className="block text-sm font-medium text-text">
        Motivo <span className="text-danger-700">*</span>
        <textarea
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          rows={2}
          maxLength={200}
          placeholder="Ej.: se abrió dos veces"
          className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text focus:border-brand-700 focus:outline-none focus:ring-1 focus:ring-brand-700"
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={enviando}>
          Volver
        </Button>
        <Button variant="danger" onClick={anular} loading={enviando} disabled={!valido}>
          Anular cuenta
        </Button>
      </div>
    </Modal>
  );
}
