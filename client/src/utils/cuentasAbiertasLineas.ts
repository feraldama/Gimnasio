/**
 * Agrupa las líneas vigentes de una cuenta abierta para mostrarlas (tarjeta) y
 * cargarlas al POS: "1 × MUNICH" + "3 × MUNICH" se ven como "4 × MUNICH".
 * Sólo se juntan las del mismo producto al mismo precio por unidad (la cancha
 * a 30.000 y a 50.000 quedan separadas). El detalle sigue mostrando cada línea.
 */
interface LineaCuenta {
  CuentaAbiertaItemId: number;
  ProductoId: number;
  ProductoNombre?: string | null;
  CuentaAbiertaItemCantidad: number;
  CuentaAbiertaItemPrecio: number;
  CuentaAbiertaItemAnulado: "S" | "N";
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
}

export function agruparLineas<T extends LineaCuenta>(items: T[]): LineaAgrupada<T>[] {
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
      });
    }
  }
  return [...grupos.values()];
}
