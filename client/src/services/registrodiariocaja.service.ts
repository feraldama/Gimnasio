import api from "./api";
import type { AxiosError } from "axios";

export const aperturaCierreCaja = async (data: {
  apertura: 0 | 1;
  CajaId: string | number;
  Monto: number;
  UsuarioId?: string | number;
}) => {
  try {
    const response = await api.post(
      "/registrodiariocaja/apertura-cierre",
      data
    );
    return response.data;
  } catch (error) {
    const axiosError = error as AxiosError<{ message?: string }>;
    throw (
      axiosError.response?.data || {
        message: "Error en apertura/cierre de caja",
      }
    );
  }
};

export const getTurnoActual = async (cajaId: string | number) => {
  try {
    const response = await api.get(`/registrodiariocaja/turno-actual`, {
      params: { cajaId },
    });
    return response.data;
  } catch (error) {
    const axiosError = error as AxiosError<{ message?: string }>;
    throw (
      axiosError.response?.data || {
        message: "Error al cargar los registros del turno",
      }
    );
  }
};

export const getEstadoAperturaPorUsuario = async (
  usuarioId: string | number
) => {
  try {
    const response = await api.get(`/registrodiariocaja/estado-apertura`, {
      params: { usuarioId },
    });
    return response.data;
  } catch (error) {
    const axiosError = error as AxiosError<{ message?: string }>;
    throw (
      axiosError.response?.data || {
        message: "Error al consultar estado de apertura de caja",
      }
    );
  }
};

// Pago o ingreso desde el POS sobre la caja abierta del usuario. El servidor
// busca la caja, graba el movimiento y ajusta el cajón en una transacción.
export interface PagoCajaInput {
  TipoGastoId: number;
  TipoGastoGrupoId: number;
  RegistroDiarioCajaDetalle: string;
  RegistroDiarioCajaMonto: number;
}

export const registrarPagoCaja = async (data: PagoCajaInput) => {
  try {
    const response = await api.post("/registrodiariocaja/pago", data);
    return response.data;
  } catch (error) {
    const axiosError = error as AxiosError<{ message?: string }>;
    throw axiosError.response?.data || { message: "No se pudo registrar el pago" };
  }
};
