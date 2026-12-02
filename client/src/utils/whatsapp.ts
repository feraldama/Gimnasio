// Enlaces de WhatsApp (https://wa.me/<número>?text=<mensaje>).
//
// El número ya viene en formato internacional desde la API (campo
// `whatsapp`, ver api/utils/whatsapp.js): acá sólo se arma el enlace con el
// mensaje sugerido. WhatsApp lo abre escrito pero sin enviar, así que quien
// lo manda puede cambiarlo antes.

/** "JUAN CARLOS" → "Juan". */
export function primerNombre(nombre: string): string {
  const p = String(nombre || "").trim().split(/\s+/)[0] || "";
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : "";
}

export function enlaceWhatsApp(numero: string, mensaje: string): string {
  return `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}`;
}

/** Mensaje sugerido para invitar a volver a un socio cuyo plan venció. */
export function mensajeRecuperar({
  nombre,
  planNombre,
  vencio,
}: {
  nombre: string;
  planNombre: string;
  /** dd/mm/aaaa */
  vencio: string;
}): string {
  const saludo = primerNombre(nombre);
  return (
    `Hola${saludo ? ` ${saludo}` : ""}! Te escribimos del gimnasio. ` +
    `Tu plan ${planNombre} venció el ${vencio} y te extrañamos. ` +
    `¿Te gustaría volver? Respondenos y te ayudamos a renovar.`
  );
}
