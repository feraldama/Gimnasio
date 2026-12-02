// Sexo y fecha de nacimiento en el formulario de cliente.
//
// La regla es la de la API (api/utils/datosCliente.js) y la del reporte
// "Perfil de los socios": una edad entre 10 y 100 años. Acá se valida antes
// de enviar para no perder lo cargado; la API valida igual.
//
// En la base "sin fecha" es 1900-01-01 (la columna no admite NULL): se
// muestra vacío.

export const EDAD_MIN = 10;
export const EDAD_MAX = 100;
const SIN_FECHA_HASTA = "1901-01-01";

/** Valor para el input date: vacío si es el "sin fecha" de la base. */
export function fechaNacimientoParaInput(v: unknown): string {
  const t = String(v ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) && t > SIN_FECHA_HASTA ? t : "";
}

/** Sexo para el select: "F", "M" o "" (en la base va en minúscula). */
export function sexoParaSelect(v: unknown): "F" | "M" | "" {
  const t = String(v ?? "").trim().toUpperCase();
  return t === "F" || t === "M" ? t : "";
}

function edadEn(nacimiento: string, hoy: string): number {
  const [an, mn, dn] = nacimiento.split("-").map(Number);
  const [ah, mh, dh] = hoy.split("-").map(Number);
  let edad = ah - an;
  if (mh < mn || (mh === mn && dh < dn)) edad -= 1;
  return edad;
}

export interface ErroresDatosSocio {
  ClienteSexo?: string;
  ClienteFechaNacimiento?: string;
}

/**
 * Errores de sexo y fecha de nacimiento.
 * - `obligatorios`: al cargar un socio los dos datos se piden.
 * - `fechaOriginal`: en una edición, una fecha que no se tocó no se valida
 *   (puede ser un dato viejo del import; la API tampoco la rechaza).
 */
export function validarDatosSocio({
  sexo,
  nacimiento,
  obligatorios,
  fechaOriginal,
  hoy,
}: {
  sexo: string;
  nacimiento: string;
  obligatorios: boolean;
  fechaOriginal?: string;
  hoy: string;
}): ErroresDatosSocio {
  const errores: ErroresDatosSocio = {};
  if (obligatorios && !sexo) errores.ClienteSexo = "Elegí el sexo.";

  if (!nacimiento) {
    if (obligatorios) {
      errores.ClienteFechaNacimiento = "Cargá la fecha de nacimiento.";
    }
  } else if (nacimiento !== fechaOriginal) {
    const edad = edadEn(nacimiento, hoy);
    if (edad < EDAD_MIN || edad > EDAD_MAX) {
      errores.ClienteFechaNacimiento = `La edad tiene que estar entre ${EDAD_MIN} y ${EDAD_MAX} años (con esta fecha serían ${edad}).`;
    }
  }
  return errores;
}
