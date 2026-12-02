// Número de WhatsApp para un enlace https://wa.me/<número> a partir del
// teléfono del cliente. Sólo celulares de Paraguay (9XX XXX XXX): en la base
// están con el 0 (0981123456) o sin él (981123456). Una línea baja o un
// número incompleto devuelve null: no tiene sentido ofrecer el botón.
const PAIS = "595";

/** "595981123456" o null. */
function numeroWhatsApp(telefono) {
  let d = String(telefono ?? "").replace(/\D/g, "");
  if (d.startsWith(PAIS) && d.length === 12) d = d.slice(PAIS.length);
  else if (d.length === 10 && d.startsWith("09")) d = d.slice(1);
  return d.length === 9 && d.startsWith("9") ? PAIS + d : null;
}

module.exports = { numeroWhatsApp };
