import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import Swal from "sweetalert2";
import {
  ArrowPathIcon,
  BanknotesIcon,
  ClipboardDocumentListIcon,
  MagnifyingGlassIcon,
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
import {
  abrirCuenta,
  anotarEnCuenta,
  anularCuenta,
  editarCuenta,
  getCuentaAbierta,
  getCuentasAbiertas,
  quitarDeCuenta,
  type CobroCuentaState,
  type CuentaAbierta,
} from "../../services/cuentasAbiertas.service";
import { formatMiles } from "../../utils/utils";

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

const normalizar = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Precio por unidad que usa el POS. */
const precioUnidad = (p: ProductoCatalogo) =>
  Number(p.ProductoPrecioUnitario || p.ProductoPrecioVenta || 0);

const hora = (f: string | null) => {
  if (!f) return "";
  const d = new Date(f);
  if (isNaN(d.getTime())) return String(f);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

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
  const [nombreNueva, setNombreNueva] = useState("");
  const [abriendo, setAbriendo] = useState(false);
  const [filtro, setFiltro] = useState("");
  const [anotando, setAnotando] = useState<CuentaAbierta | null>(null);
  const [detalle, setDetalle] = useState<CuentaAbierta | null>(null);
  const [anulando, setAnulando] = useState<CuentaAbierta | null>(null);

  const cargar = useCallback(async (silencioso = false) => {
    if (!silencioso) setCargando(true);
    try {
      setCuentas(await getCuentasAbiertas());
      setError(null);
    } catch (e) {
      setError(mensaje(e, "No se pudieron cargar las cuentas"));
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    if (!puedeLeer) return;
    cargar();
    // Otros cajeros pueden estar anotando: refresco periódico.
    const t = setInterval(() => cargar(true), REFRESCO_MS);
    return () => clearInterval(t);
  }, [cargar, puedeLeer]);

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

  const abrir = async () => {
    const nombre = nombreNueva.trim();
    if (!nombre) return;
    setAbriendo(true);
    try {
      const c = await abrirCuenta({ Nombre: nombre });
      actualizar(c);
      setNombreNueva("");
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

  const termino = normalizar(filtro.trim());
  const visibles = termino
    ? cuentas.filter((c) => normalizar(`${c.CuentaAbiertaNombre} ${c.cliente_nombre}`).includes(termino))
    : cuentas;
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
            {user?.LocalId ? "" : " · usuario sin local asignado"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {puedeCrear && (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                abrir();
              }}
            >
              <TextInput
                placeholder="Nombre o apodo (ej.: Nino)"
                value={nombreNueva}
                maxLength={60}
                onChange={(e) => setNombreNueva(e.target.value)}
                aria-label="Nombre de la cuenta nueva"
              />
              <Button type="submit" leftIcon={PlusIcon} loading={abriendo} disabled={!nombreNueva.trim()}>
                Abrir cuenta
              </Button>
            </form>
          )}
          <Button variant="ghost" leftIcon={ArrowPathIcon} onClick={() => cargar()} aria-label="Actualizar">
            Actualizar
          </Button>
        </div>
      </div>

      {cuentas.length > 6 && (
        <TextInput
          leftIcon={MagnifyingGlassIcon}
          placeholder="Buscar cuenta…"
          value={filtro}
          onChange={(e) => setFiltro(e.target.value)}
          aria-label="Buscar cuenta"
        />
      )}

      {cargando ? (
        <LoadingState message="Cargando cuentas…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => cargar()} />
      ) : visibles.length === 0 ? (
        <EmptyState
          icon={ClipboardDocumentListIcon}
          title={cuentas.length ? "Ninguna cuenta coincide" : "No hay cuentas abiertas"}
          description={
            cuentas.length ? undefined : "Escribí un nombre arriba y tocá “Abrir cuenta” para empezar a anotar."
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visibles.map((c) => (
            <TarjetaCuenta
              key={c.CuentaAbiertaId}
              cuenta={c}
              puedeAnotar={puedeCrear}
              puedeEditar={puedeEditar}
              puedeAnular={puedeAnular}
              puedeCobrar={puedeCobrar}
              onAnotar={() => setAnotando(c)}
              onQuitar={(itemId, texto) => quitar(c, itemId, texto)}
              onRenombrar={() => renombrar(c)}
              onDetalle={async () => {
                try {
                  setDetalle(await getCuentaAbierta(c.CuentaAbiertaId));
                } catch (e) {
                  Swal.fire({ icon: "error", title: "No se pudo abrir", text: mensaje(e, "") });
                }
              }}
              onAnular={() => setAnulando(c)}
              onCobrar={(credito) => cobrar(c, credito)}
            />
          ))}
        </div>
      )}

      {anotando && (
        <ModalAnotar
          cuenta={cuentas.find((x) => x.CuentaAbiertaId === anotando.CuentaAbiertaId) || anotando}
          localId={Number(user?.LocalId) || null}
          onAnotado={actualizar}
          onClose={() => setAnotando(null)}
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

function TarjetaCuenta({
  cuenta: c,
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
  return (
    <div className="flex flex-col rounded-lg border border-border bg-surface shadow-sm">
      <div className="flex items-start justify-between gap-2 border-b border-border p-3">
        <div className="min-w-0">
          <button
            type="button"
            className="truncate text-left text-lg font-semibold text-text-strong hover:underline disabled:no-underline"
            onClick={onRenombrar}
            disabled={!puedeEditar}
            title={puedeEditar ? "Cambiar nombre" : undefined}
          >
            {c.CuentaAbiertaNombre}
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
        </div>
        <div className="text-right">
          <div className="font-num text-xl font-bold text-text-strong">{formatMiles(c.total)}</div>
          <button type="button" className="text-xs text-brand-700 hover:underline" onClick={onDetalle}>
            Ver detalle
          </button>
        </div>
      </div>

      <ul className="flex-1 divide-y divide-border px-3">
        {c.items.length === 0 && <li className="py-3 text-sm text-text-muted">Sin anotaciones todavía.</li>}
        {c.items.map((i) => {
          const texto = `${i.CuentaAbiertaItemCantidad} × ${i.ProductoNombre || `Producto ${i.ProductoId}`}`;
          return (
            <li key={i.CuentaAbiertaItemId} className="flex items-center justify-between gap-2 py-1.5 text-sm">
              <span className="min-w-0 truncate text-text" title={`Anotó ${i.UsuarioId} · ${hora(i.CuentaAbiertaItemFecha)}`}>
                {texto}
              </span>
              <span className="flex items-center gap-1">
                <span className="font-num text-text-muted">
                  {formatMiles(i.CuentaAbiertaItemCantidad * i.CuentaAbiertaItemPrecio)}
                </span>
                {puedeEditar && (
                  <button
                    type="button"
                    onClick={() => onQuitar(i.CuentaAbiertaItemId, texto)}
                    className="rounded p-0.5 text-text-muted hover:bg-danger-50 hover:text-danger-700"
                    aria-label={`Quitar ${texto}`}
                  >
                    <XMarkIcon className="h-4 w-4" />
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
          <button type="button" onClick={onAnular} className="w-full text-center text-xs text-danger-700 hover:underline">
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
  onAnotado,
  onClose,
}: {
  cuenta: CuentaAbierta;
  localId: number | null;
  onAnotado: (c: CuentaAbierta) => void;
  onClose: () => void;
}) {
  const [catalogo, setCatalogo] = useState<ProductoCatalogo[]>([]);
  const [combos, setCombos] = useState<Combo[]>([]);
  const [errorCatalogo, setErrorCatalogo] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [elegido, setElegido] = useState<ProductoCatalogo | null>(null);
  const [cantidad, setCantidad] = useState("1");
  const [precio, setPrecio] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ultimo, setUltimo] = useState<string | null>(null);
  const buscarRef = useRef<HTMLInputElement>(null);
  const precioRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getProductosAll(localId ? { localIdOrZero: localId } : undefined)
      .then((r: { data: ProductoCatalogo[] }) => setCatalogo(r.data || []))
      .catch((e: unknown) => setErrorCatalogo(mensaje(e, "No se pudo cargar el catálogo")));
    getCombos(1, 200)
      .then((r: { data: Combo[] }) => setCombos(r.data || []))
      .catch(() => setCombos([]));
  }, [localId]);

  useEffect(() => {
    buscarRef.current?.focus();
  }, []);

  const termino = normalizar(busqueda.trim());
  const sugeridos = useMemo(
    () =>
      termino
        ? catalogo
            .filter((p) => normalizar(`${p.ProductoNombre} ${p.ProductoCodigo || ""}`).includes(termino))
            .slice(0, 8)
        : [],
    [catalogo, termino],
  );

  const elegir = (p: ProductoCatalogo) => {
    setElegido(p);
    setCantidad("1");
    // Servicio (cancha, lavado): sin precio sugerido si es 0, se tipea.
    const sugerido = precioUnidad(p);
    setPrecio(sugerido ? String(sugerido) : "");
    setBusqueda("");
    setError(null);
    setTimeout(() => precioRef.current?.focus(), 0);
  };

  const enviar = async (body: { ProductoId: number; Cantidad: number; Precio: number }, texto: string) => {
    setEnviando(true);
    setError(null);
    try {
      onAnotado(await anotarEnCuenta(cuenta.CuentaAbiertaId, body));
      setUltimo(texto);
      setElegido(null);
      setCantidad("1");
      setPrecio("");
      setTimeout(() => buscarRef.current?.focus(), 0);
    } catch (e) {
      setError(mensaje(e, "No se pudo anotar"));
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
      {combos.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {combos.map((k) => (
            <Button key={k.ComboId} size="sm" variant="outline" disabled={enviando} onClick={() => anotarCombo(k)}>
              {k.ComboDescripcion} · {formatMiles(k.ComboPrecio)}
            </Button>
          ))}
        </div>
      )}

      {!elegido ? (
        <div className="relative">
          <TextInput
            ref={buscarRef}
            leftIcon={MagnifyingGlassIcon}
            placeholder="Buscar producto (ej.: cancha, grip, agua)…"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && sugeridos[0]) {
                e.preventDefault();
                elegir(sugeridos[0]);
              }
            }}
            aria-label="Buscar producto"
          />
          {errorCatalogo && <p className="mt-1 text-sm text-danger-700">{errorCatalogo}</p>}
          {sugeridos.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-60 w-full overflow-y-auto rounded-md border border-border bg-surface shadow-lg">
              {sugeridos.map((p) => (
                <li key={p.ProductoId}>
                  <button
                    type="button"
                    onClick={() => elegir(p)}
                    className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-surface-sunken"
                  >
                    <span className="text-text">{p.ProductoNombre}</span>
                    <span className="font-num text-text-muted">
                      {precioUnidad(p) ? formatMiles(precioUnidad(p)) : "precio a mano"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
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

      {error && <p className="text-sm text-danger-700">{error}</p>}
      {ultimo && !error && <p className="text-sm text-success-700">Anotado: {ultimo}</p>}

      <div className="flex items-center justify-between border-t border-border pt-3 text-sm">
        <span className="text-text-muted">
          {cuenta.items.length} {cuenta.items.length === 1 ? "línea" : "líneas"} · total{" "}
          <span className="font-num font-semibold text-text-strong">Gs. {formatMiles(cuenta.total)}</span>
        </span>
        <Button variant="ghost" onClick={onClose} disabled={enviando}>
          Listo
        </Button>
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
function ModalDetalle({ cuenta: c, onClose }: { cuenta: CuentaAbierta; onClose: () => void }) {
  return (
    <Modal titulo={`Cuenta de ${c.CuentaAbiertaNombre}`} onClose={onClose} ancho="max-w-2xl">
      <div className="text-sm text-text-muted">
        {ESTADO_TEXTO[c.CuentaAbiertaEstado]} · abierta {hora(c.CuentaAbiertaFecha)} por {c.UsuarioId}
        {c.cliente_nombre ? ` · cliente ${c.cliente_nombre}` : ""}
        {c.VentaId ? ` · venta N° ${c.VentaId}` : ""}
        {c.CuentaAbiertaMotivo ? ` · motivo: ${c.CuentaAbiertaMotivo}` : ""}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-text-muted">
            <th className="py-1">Producto</th>
            <th className="py-1 text-right">Total</th>
            <th className="py-1">Anotó</th>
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
                <td className="py-1.5 text-xs text-text-muted">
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
      {error && <p className="text-sm text-danger-700">{error}</p>}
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
