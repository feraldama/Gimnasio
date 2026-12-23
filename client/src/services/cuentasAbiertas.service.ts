import type { PagosCuenta, TurnoCaja, VentasDirectas } from "../utils/cuentasAbiertasHistorial";
import api from "./api";
import type { AxiosError } from "axios";

/** A abierta · C cobrada · R pasada a crédito · X anulada */
export type EstadoCuenta = "A" | "C" | "R" | "X";

export interface CuentaAbiertaItem {
  CuentaAbiertaItemId: number;
  CuentaAbiertaId: number;
  ProductoId: number;
  ProductoNombre: string | null;
  ProductoServicio: number | null;
  CuentaAbiertaItemCantidad: number;
  /** Precio por unidad al momento de anotar. */
  CuentaAbiertaItemPrecio: number;
  CuentaAbiertaItemFecha: string;
  UsuarioId: string | null;
  CuentaAbiertaItemAnulado: "S" | "N";
  CuentaAbiertaItemAnuladoFecha: string | null;
  CuentaAbiertaItemAnuladoUsuario: string | null;
}

export interface CuentaAbierta {
  CuentaAbiertaId: number;
  CuentaAbiertaNombre: string;
  ClienteId: number | null;
  cliente_nombre: string;
  LocalId: number;
  CuentaAbiertaEstado: EstadoCuenta;
  CuentaAbiertaFecha: string;
  UsuarioId: string | null;
  VentaId: number | null;
  CuentaAbiertaCierre: string | null;
  CuentaAbiertaUsuarioCierre: string | null;
  CuentaAbiertaMotivo: string | null;
  items: CuentaAbiertaItem[];
  /** Suma de las líneas no quitadas. */
  total: number;
  /** Sólo en las cerradas: cómo se cobró la venta (null si se anuló). */
  pagos?: PagosCuenta | null;
  /** Sólo en las cerradas: total de la venta (puede no ser `total`); null si se anuló. */
  cobrado?: number | null;
}

const falla = (error: unknown, mensaje: string) => {
  const e = error as AxiosError<{ message?: string }>;
  return e.response?.data || { message: mensaje };
};

/**
 * Sin fecha: las del estado pedido (por defecto, abiertas). Con fecha (AAAA-MM-DD): las cerradas ese día.
 * localId: sólo lo usa la API para un usuario sin local asignado (admin); a los demás les toca el suyo.
 */
export const getCuentasAbiertas = async (
  estado?: EstadoCuenta[],
  fecha?: string,
  localId?: number | null,
): Promise<CuentaAbierta[]> => {
  try {
    const r = await api.get("/cuentas-abiertas", {
      params: {
        ...(estado?.length ? { estado: estado.join(",") } : {}),
        ...(fecha ? { fecha } : {}),
        ...(localId ? { localId } : {}),
      },
    });
    return r.data.data;
  } catch (error) {
    throw falla(error, "No se pudieron cargar las cuentas");
  }
};

/** Cuentas cerradas en un turno de caja (id de su apertura) y las ventas del turno sin cuenta. */
export const getCerradasDeTurno = async (
  turno: number,
  localId?: number | null,
): Promise<{ cuentas: CuentaAbierta[]; directas: VentasDirectas }> => {
  try {
    const r = await api.get("/cuentas-abiertas", { params: { estado: "C,R,X", turno, ...(localId ? { localId } : {}) } });
    return { cuentas: r.data.data, directas: r.data.directas };
  } catch (error) {
    throw falla(error, "No se pudieron cargar las cuentas");
  }
};

/** Turnos de caja del local de los últimos meses, el último primero. */
export const getTurnosCuentas = async (localId?: number | null): Promise<TurnoCaja[]> => {
  try {
    return (await api.get("/cuentas-abiertas/turnos", { params: localId ? { localId } : {} })).data.data;
  } catch (error) {
    throw falla(error, "No se pudieron cargar los turnos de caja");
  }
};

/** Producto de los botones "Más usados" de Anotar. */
export interface ProductoFrecuente {
  ProductoId: number;
  ProductoNombre: string;
  ProductoPrecioVenta: number | null;
  ProductoPrecioUnitario: number | null;
  ProductoServicio: number | null;
  /** Líneas vendidas o anotadas en el local en los últimos 30 días. */
  Veces: number;
}

export const getProductosFrecuentes = async (localId?: number | null): Promise<ProductoFrecuente[]> => {
  try {
    return (await api.get("/cuentas-abiertas/frecuentes", { params: localId ? { localId } : {} })).data.data;
  } catch (error) {
    throw falla(error, "No se pudieron cargar los productos más usados");
  }
};

export const getCuentaAbierta = async (id: number): Promise<CuentaAbierta> => {
  try {
    return (await api.get(`/cuentas-abiertas/${id}`)).data.data;
  } catch (error) {
    throw falla(error, "No se pudo cargar la cuenta");
  }
};

export const abrirCuenta = async (body: { Nombre: string; ClienteId?: number | null; LocalId?: number | null }) => {
  try {
    return (await api.post("/cuentas-abiertas", body)).data.data as CuentaAbierta;
  } catch (error) {
    throw falla(error, "No se pudo abrir la cuenta");
  }
};

export const editarCuenta = async (
  id: number,
  body: { Nombre: string; ClienteId?: number | null },
) => {
  try {
    return (await api.put(`/cuentas-abiertas/${id}`, body)).data.data as CuentaAbierta;
  } catch (error) {
    throw falla(error, "No se pudo guardar la cuenta");
  }
};

export const anotarEnCuenta = async (
  id: number,
  body: { ProductoId: number; Cantidad: number; Precio?: number },
) => {
  try {
    const r = (await api.post(`/cuentas-abiertas/${id}/items`, body)).data;
    // itemId: la línea que creó este pedido (para "Deshacer").
    return { cuenta: r.data as CuentaAbierta, itemId: Number(r.itemId) || null };
  } catch (error) {
    throw falla(error, "No se pudo anotar");
  }
};

export const quitarDeCuenta = async (id: number, itemId: number) => {
  try {
    return (await api.delete(`/cuentas-abiertas/${id}/items/${itemId}`)).data.data as CuentaAbierta;
  } catch (error) {
    throw falla(error, "No se pudo quitar la línea");
  }
};

export const anularCuenta = async (id: number, motivo: string) => {
  try {
    return (await api.post(`/cuentas-abiertas/${id}/anular`, { Motivo: motivo })).data
      .data as CuentaAbierta;
  } catch (error) {
    throw falla(error, "No se pudo anular la cuenta");
  }
};

/**
 * Lo que la pantalla de cuentas le pasa al POS al cobrar (navigate state).
 * credito: "Pasar a su cuenta" (el cajero elige al cliente y paga con Cuenta
 * cliente).
 */
export interface CobroCuentaState {
  cuentaAbierta: CuentaAbierta;
  credito: boolean;
}
