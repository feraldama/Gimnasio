import Swal from "sweetalert2";

/**
 * Aviso de suscripción duplicada: si el servidor responde 409
 * SUSCRIPCION_SUPERPUESTA, pregunta al cajero y reenvía confirmando. Avisa y
 * no bloquea, porque renovar por adelantado es legítimo.
 *
 * Devuelve null si el cajero cancela (no hay error que mostrar).
 */
export async function conConfirmacionSuperpuesta<T>(
  enviar: (confirmarDuplicado: boolean) => Promise<T>
): Promise<T | null> {
  try {
    return await enviar(false);
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err?.code !== "SUSCRIPCION_SUPERPUESTA") throw e;
    const r = await Swal.fire({
      icon: "warning",
      title: "Posible suscripción duplicada",
      text: err.message,
      showCancelButton: true,
      confirmButtonText: "Sí, cargar igual",
      cancelButtonText: "No, cancelar",
      focusCancel: true,
    });
    if (!r.isConfirmed) return null;
    return enviar(true);
  }
}
