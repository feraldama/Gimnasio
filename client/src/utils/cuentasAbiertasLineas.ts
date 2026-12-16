/**
 * Agrupa las líneas vigentes de una cuenta abierta para mostrarlas (tarjeta) y
 * cargarlas al POS: "1 × MUNICH" + "3 × MUNICH" se ven como "4 × MUNICH".
 * Sólo se juntan las del mismo producto al mismo precio por unidad (la cancha
 * a 30.000 y a 50.000 quedan separadas). El detalle sigue mostrando cada línea.
 * Con la lista de combos, cada grupo va a precio de combo como en el POS.
 */
interface LineaCuenta {
  CuentaAbiertaItemId: number;
  ProductoId: number;
  ProductoNombre?: string | null;
  CuentaAbiertaItemCantidad: number;
  CuentaAbiertaItemPrecio: number;
  CuentaAbiertaItemAnulado: "S" | "N";
}

export interface ComboProducto {
  ProductoId: number | string;
  ComboCantidad: number | string;
  ComboPrecio: number | string;
}

/**
 * Total de `cantidad` a `precio` con el combo del producto: combos completos
 * al precio del combo y el resto al precio anotado, como el POS. Nunca más que
 * lo anotado. Misma regla en api/utils/cuentaAbierta.js (total de la cuenta).
 */
export function totalConCombo(cantidad: number, precio: number, combo?: ComboProducto): number {
  const anotado = cantidad * precio;
  const cc = combo ? Number(combo.ComboCantidad) : 0;
  if (!combo || !(cc > 0) || cantidad < cc) return anotado;
  const conCombo = Math.floor(cantidad / cc) * Number(combo.ComboPrecio) + (cantidad % cc) * precio;
  return Math.min(anotado, conCombo);
}

export interface LineaAgrupada<T extends LineaCuenta> {
  productoId: number;
  nombre: string;
  precio: number;
  cantidad: number;
  total: number;
  /** Ids de las líneas juntadas, en el orden en que se anotaron. */
  itemIds: number[];
  /** La línea más reciente del grupo: la que quita la ✕ de la tarjeta. */
  ultimo: T;
  /** El total tiene precio de combo. */
  combo: boolean;
}

export function agruparLineas<T extends LineaCuenta>(items: T[], combos: ComboProducto[] = []): LineaAgrupada<T>[] {
  const grupos = new Map<string, LineaAgrupada<T>>();
  const vigentes = items
    .filter((i) => i.CuentaAbiertaItemAnulado === "N")
    .sort((a, b) => a.CuentaAbiertaItemId - b.CuentaAbiertaItemId);
  for (const i of vigentes) {
    const precio = Number(i.CuentaAbiertaItemPrecio);
    const cantidad = Number(i.CuentaAbiertaItemCantidad);
    const clave = `${i.ProductoId}|${precio}`;
    const g = grupos.get(clave);
    if (g) {
      g.cantidad += cantidad;
      g.total += cantidad * precio;
      g.itemIds.push(i.CuentaAbiertaItemId);
      g.ultimo = i;
    } else {
      grupos.set(clave, {
        productoId: Number(i.ProductoId),
        nombre: i.ProductoNombre || `Producto ${i.ProductoId}`,
        precio,
        cantidad,
        total: cantidad * precio,
        itemIds: [i.CuentaAbiertaItemId],
        ultimo: i,
        combo: false,
      });
    }
  }
  const comboDe = new Map(combos.map((k) => [Number(k.ProductoId), k]));
  for (const g of grupos.values()) {
    const total = totalConCombo(g.cantidad, g.precio, comboDe.get(g.productoId));
    g.combo = total < g.total;
    g.total = total;
  }
  return [...grupos.values()];
}
