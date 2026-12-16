/**
 * Reglas de búsqueda de Cuentas abiertas, pensadas para anotar rápido en un
 * torneo: una sola caja que busca o abre la cuenta, y "3 agua" para anotar
 * tres de una vez.
 */

export const normalizar = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const palabras = (s: string) => normalizar(s).split(/\s+/).filter(Boolean);

/** Todas las palabras buscadas aparecen en el texto, en cualquier orden. */
export function coincide(busqueda: string, texto: string): boolean {
  const t = normalizar(texto);
  return palabras(busqueda).every((p) => t.includes(p));
}

/** Cada palabra buscada es el principio de alguna palabra del texto. */
export function coincideInicio(busqueda: string, texto: string): boolean {
  const ps = palabras(texto);
  return palabras(busqueda).every((b) => ps.some((p) => p.startsWith(b)));
}

interface ProductoBuscable {
  ProductoId: number;
  ProductoNombre: string;
  ProductoCodigo?: string | null;
}

/**
 * Productos que coinciden, los mejores primero: el nombre empieza con lo
 * buscado, después cada palabra empieza una palabra del nombre, después está
 * en cualquier parte (también el código). A igual coincidencia van primero
 * los de `primero` (los más usados), en ese orden.
 */
export function buscarProductos<T extends ProductoBuscable>(
  termino: string,
  productos: T[],
  { max = 12, primero = [] }: { max?: number; primero?: number[] } = {},
): T[] {
  const t = normalizar(termino.trim());
  if (!t) return [];
  const uso = new Map(primero.map((id, i) => [id, i]));
  const nivel = (p: T) => {
    if (normalizar(p.ProductoNombre).startsWith(t)) return 0;
    if (coincideInicio(t, p.ProductoNombre)) return 1;
    return coincide(t, `${p.ProductoNombre} ${p.ProductoCodigo || ""}`) ? 2 : -1;
  };
  return productos
    .map((p, i) => ({ p, i, n: nivel(p) }))
    .filter((x) => x.n >= 0)
    .sort(
      (a, b) =>
        a.n - b.n ||
        (uso.get(a.p.ProductoId) ?? Infinity) - (uso.get(b.p.ProductoId) ?? Infinity) ||
        a.i - b.i,
    )
    .slice(0, max)
    .map((x) => x.p);
}

// 1 a 99, con "x" o "*" opcional: "3 agua", "3x agua", "agua x3", "agua 3".
const ADELANTE = /^([1-9]\d?)\s*[x×*]?\s+(.+)$|^([1-9]\d?)\s*[x×*]\s*(.+)$/i;
const ATRAS = /^(.+?)\s+[x×*]?\s*([1-9]\d?)$|^(.+?)\s*[x×*]\s*([1-9]\d?)$/i;

/** Números enteros que aparecen en un nombre ("COCA COLA 500ML" → 500). */
const numerosDe = (nombre: string) => (nombre.match(/\d+/g) || []).map(Number);

/**
 * Separa la cantidad del producto buscado. Un número adelante ("3 coca") es
 * siempre la cantidad. Atrás ("coca 3") también, salvo que sea un número del
 * nombre de algún producto que coincide ("kent 20", "coca 500"). Sólo un
 * número ("4") es la cantidad para el próximo botón que se toque.
 */
export function separarCantidad(
  texto: string,
  nombres: string[],
): { cantidad: number | null; termino: string } {
  const limpio = texto.trim().replace(/\s+/g, " ");
  if (/^[1-9]\d?$/.test(limpio)) return { cantidad: Number(limpio), termino: "" };
  const a = limpio.match(ADELANTE);
  if (a) return { cantidad: Number(a[1] ?? a[3]), termino: (a[2] ?? a[4]).trim() };
  const b = limpio.match(ATRAS);
  if (b) {
    const cantidad = Number(b[2] ?? b[4]);
    const termino = (b[1] ?? b[3]).trim();
    const esDelNombre = nombres.some(
      (n) => coincide(termino, n) && numerosDe(n).includes(cantidad),
    );
    if (!esDelNombre) return { cantidad, termino };
  }
  return { cantidad: null, termino: limpio };
}

interface CuentaBuscable {
  CuentaAbiertaId: number;
  CuentaAbiertaNombre: string;
  cliente_nombre?: string | null;
}

/** Cuentas que coinciden con lo escrito (por nombre o por cliente). */
export function filtrarCuentas<T extends CuentaBuscable>(texto: string, cuentas: T[]): T[] {
  return cuentas.filter((c) => coincide(texto, `${c.CuentaAbiertaNombre} ${c.cliente_nombre || ""}`));
}

export type DecisionCuenta<T> =
  | { tipo: "vacia" }
  | { tipo: "existente"; cuenta: T }
  | { tipo: "nueva"; nombre: string }
  | { tipo: "varias"; cantidad: number };

/**
 * Qué hace Enter en la caja única: el nombre exacto gana; si no, una sola
 * cuenta cuyo nombre o cliente tiene palabras que empiezan con lo escrito
 * ("mari" → Mariana); sin coincidencias, abrir una nueva con ese nombre; si
 * hay varias, que el cajero elija la tarjeta. Un nombre nuevo que está dentro
 * de otro ("Ana" con Mariana abierta) abre una cuenta nueva, no entra a esa.
 */
export function decidirCuenta<T extends CuentaBuscable>(texto: string, cuentas: T[]): DecisionCuenta<T> {
  const nombre = texto.trim().replace(/\s+/g, " ");
  if (!nombre) return { tipo: "vacia" };
  const exactas = cuentas.filter((c) => normalizar(c.CuentaAbiertaNombre.trim()) === normalizar(nombre));
  if (exactas.length === 1) return { tipo: "existente", cuenta: exactas[0] };
  if (exactas.length > 1) return { tipo: "varias", cantidad: exactas.length };
  const parecidas = cuentas.filter((c) =>
    coincideInicio(nombre, `${c.CuentaAbiertaNombre} ${c.cliente_nombre || ""}`),
  );
  if (parecidas.length === 1) return { tipo: "existente", cuenta: parecidas[0] };
  if (parecidas.length === 0) return { tipo: "nueva", nombre };
  return { tipo: "varias", cantidad: parecidas.length };
}
