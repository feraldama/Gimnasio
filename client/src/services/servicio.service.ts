import api from "./api";

// Estado del servicio (suspensión por falta de pago). Lo decide el servidor
// con SERVICIO_CORTE_EN; ver api/middlewares/servicio.js.
export interface EstadoServicio {
  estado: "ACTIVO" | "AVISO" | "SUSPENDIDO";
  corteEn: string | null;
  mensaje: string | null;
}

export const EVENTO_SERVICIO_SUSPENDIDO = "servicio-suspendido";

export const getEstadoServicio = async (): Promise<EstadoServicio> => {
  const response = await api.get("/servicio/estado");
  return response.data;
};
