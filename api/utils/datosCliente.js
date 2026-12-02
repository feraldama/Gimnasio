// Sexo y fecha de nacimiento del cliente al darlo de alta o editarlo.
//
// Son los datos del reporte "Perfil de los socios". La regla de qué fecha es
// válida es la misma que usa ese reporte para listar datos a corregir
// (utils/perfilSocios.js): una edad entre 10 y 100 años.
//
// En la base las dos columnas son NOT NULL: "sin dato" es '' para el sexo y
// 1900-01-01 para la fecha (lo mismo que deja el import de clientes). El sexo
// se guarda en minúscula ('f'/'m'), como lo cargó el import.
//
// La API no exige los datos: el cliente de cancha o cantina no los necesita.
// El formulario los pide como obligatorios cuando se carga un socio.
const {
  edadEn,
  EDAD_MIN,
  EDAD_MAX,
  SIN_FECHA_HASTA,
} = require("./perfilSocios");

const SIN_FECHA_NACIMIENTO = "1900-01-01";

const vacio = (v) => v == null || String(v).trim() === "";

/** 'f' | 'm' | '' (sin dato), o { error }. */
function normalizarSexo(v) {
  if (vacio(v)) return { valor: "" };
  const t = String(v).trim().toLowerCase();
  if (t === "f" || t === "m") return { valor: t };
  return { error: "El sexo tiene que ser F (femenino) o M (masculino)." };
}

/** 'YYYY-MM-DD' válida, SIN_FECHA_NACIMIENTO si viene vacía, o { error }. */
function normalizarNacimiento(v, hoy) {
  if (vacio(v)) return { valor: SIN_FECHA_NACIMIENTO };
  const t = String(v).trim();
  const [a, m, d] = t.split("-").map(Number);
  const fecha = new Date(a, m - 1, d);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(t) ||
    fecha.getFullYear() !== a ||
    fecha.getMonth() !== m - 1 ||
    fecha.getDate() !== d
  ) {
    return { error: "La fecha de nacimiento no es una fecha (AAAA-MM-DD)." };
  }
  // 1900-01-01 (y cualquier fecha hasta 1901) es el "sin fecha" de la base:
  // la pantalla de edición lo reenvía tal cual.
  if (t <= SIN_FECHA_HASTA) return { valor: SIN_FECHA_NACIMIENTO };
  const edad = edadEn(t, hoy);
  if (edad === null || edad < EDAD_MIN || edad > EDAD_MAX) {
    return {
      error: `La fecha de nacimiento no es válida: la edad tiene que estar entre ${EDAD_MIN} y ${EDAD_MAX} años.`,
    };
  }
  return { valor: t };
}

/**
 * Sexo y fecha de nacimiento de un body de alta/edición, sólo los campos que
 * vinieron (en una edición, lo que no vino no se toca).
 *
 * `actual` es el cliente guardado (en una edición). Una fecha igual a la
 * guardada no se valida ni se reescribe: la pantalla de edición reenvía el
 * cliente entero, y un dato viejo del import no tiene que impedir cambiarle
 * el teléfono. El reporte "Perfil de los socios" lo sigue listando.
 * @returns {{ datos: object } | { error: string }}
 */
function datosDeSocio(body, hoy, actual = null) {
  const datos = {};
  const fechaGuardada = actual
    ? String(actual.ClienteFechaNacimiento ?? "").slice(0, 10)
    : null;
  if (
    fechaGuardada !== null &&
    String(body.ClienteFechaNacimiento ?? "").trim() === fechaGuardada
  ) {
    body = { ...body, ClienteFechaNacimiento: undefined };
  }
  if (body.ClienteSexo !== undefined) {
    const r = normalizarSexo(body.ClienteSexo);
    if (r.error) return { error: r.error };
    datos.ClienteSexo = r.valor;
  }
  if (body.ClienteFechaNacimiento !== undefined) {
    const r = normalizarNacimiento(body.ClienteFechaNacimiento, hoy);
    if (r.error) return { error: r.error };
    datos.ClienteFechaNacimiento = r.valor;
  }
  return { datos };
}

module.exports = {
  SIN_FECHA_NACIMIENTO,
  normalizarSexo,
  normalizarNacimiento,
  datosDeSocio,
};
