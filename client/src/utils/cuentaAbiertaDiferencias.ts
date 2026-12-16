/**
 * Compara lo anotado en una cuenta abierta con lo que el cajero tiene en el
 * carrito al ir a cobrarla. El cajero puede corregir el carrito (por ejemplo
 * "eso no lo consumí"), pero se le avisa la diferencia antes de cobrar,
 * porque al confirmar la cuenta queda cerrada y lo quitado no se cobra.
 */
export interface LineaComparable {
  productoId: number;
  nombre: string;
  cantidad: number;
  total: number;
}

export interface DiferenciaCuenta {
  productoId: number;
  nombre: string;
  anotado: { cantidad: number; total: number };
  enCarrito: { cantidad: number; total: number };
}

function agrupar(lineas: LineaComparable[]) {
  const m = new Map<number, LineaComparable>();
  for (const l of lineas) {
    const id = Number(l.productoId);
    const prev = m.get(id);
    m.set(id, {
      productoId: id,
      nombre: prev?.nombre || l.nombre,
      cantidad: (prev?.cantidad ?? 0) + Number(l.cantidad),
      total: (prev?.total ?? 0) + Math.round(Number(l.total)),
    });
  }
  return m;
}

/** Productos cuya cantidad o importe cambió (incluye agregados y quitados). */
export function diferenciasCuenta(
  anotado: LineaComparable[],
  carrito: LineaComparable[],
): DiferenciaCuenta[] {
  const a = agrupar(anotado);
  const c = agrupar(carrito);
  const ids = [...new Set([...a.keys(), ...c.keys()])];
  const out: DiferenciaCuenta[] = [];
  for (const id of ids) {
    const x = a.get(id);
    const y = c.get(id);
    const anot = { cantidad: x?.cantidad ?? 0, total: x?.total ?? 0 };
    const carr = { cantidad: y?.cantidad ?? 0, total: y?.total ?? 0 };
    if (anot.cantidad !== carr.cantidad || anot.total !== carr.total) {
      out.push({
        productoId: id,
        nombre: x?.nombre || y?.nombre || `Producto ${id}`,
        anotado: anot,
        enCarrito: carr,
      });
    }
  }
  return out;
}
