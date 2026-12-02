// Reporte "Perfil de los socios" (Reportes Gráficos): socios activos por
// sexo, rango de edad y plan, para orientar promociones y clases.
//
// DEFINICIONES
//   SOCIO ACTIVO   Cliente con una suscripción no anulada ni suspendida
//                  (estado distinto de 'C' y 'S') que cubre la fecha de corte.
//                  Es la misma regla de "activos al cierre" del Tablero.
//   FECHA DE CORTE Último día del mes pedido; si el mes no terminó, hoy (a fin
//                  de mes casi nadie tiene la cobertura cargada todavía y el
//                  reporte saldría vacío).
//   EDAD           Años cumplidos a la fecha de corte.
//
// CALIDAD DE DATOS
//   La fecha de nacimiento falta en muchos clientes (vacía, o 1900-01-01 que
//   pone el import cuando no venía) y en otros es imposible: hay fechas del
//   año en curso, casi seguro la fecha de carga en lugar de la de nacimiento.
//   Una edad menor a 10 o mayor a 100 se separa como "Fecha inválida" en vez
//   de contarla como un socio de 0 años, que arruinaría el promedio. El
//   reporte lista a esos socios para que se corrijan.

const RANGOS = [
  "Menos de 18",
  "18 a 24",
  "25 a 34",
  "35 a 44",
  "45 a 54",
  "55 o más",
  "Sin fecha",
  "Fecha inválida",
];
const EDAD_MIN = 10;
const EDAD_MAX = 100;
const SIN_FECHA_HASTA = "1901-01-01";

const pad = (n) => String(n).padStart(2, "0");

/** Fecha de corte 'YYYY-MM-DD': fin del mes, o hoy si el mes no terminó. */
function fechaDeCorte(anio, mes, hoy) {
  const fin = `${anio}-${pad(mes)}-${pad(new Date(anio, mes, 0).getDate())}`;
  return fin < hoy ? fin : hoy;
}

/** Años cumplidos a `fecha` ('YYYY-MM-DD'); null si no hay fecha de nacimiento. */
function edadEn(nacimiento, fecha) {
  const n = String(nacimiento || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(n) || n <= SIN_FECHA_HASTA) return null;
  const [an, mn, dn] = n.split("-").map(Number);
  const [af, mf, df] = String(fecha).slice(0, 10).split("-").map(Number);
  let edad = af - an;
  if (mf < mn || (mf === mn && df < dn)) edad -= 1;
  return edad;
}

function rangoDeEdad(edad) {
  if (edad === null) return "Sin fecha";
  if (edad < EDAD_MIN || edad > EDAD_MAX) return "Fecha inválida";
  if (edad < 18) return "Menos de 18";
  if (edad <= 24) return "18 a 24";
  if (edad <= 34) return "25 a 34";
  if (edad <= 44) return "35 a 44";
  if (edad <= 54) return "45 a 54";
  return "55 o más";
}

/** 'F' | 'M' | 'sinDato'. En la base se guarda 'f'/'m' o vacío. */
function sexoNormalizado(s) {
  const t = String(s || "").trim().toUpperCase();
  return t === "F" || t === "M" ? t : "sinDato";
}

const ddmmaaaa = (iso) => {
  const [a, m, d] = String(iso).slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
};

const filaVacia = (extra) => ({ ...extra, F: 0, M: 0, sinDato: 0, total: 0 });

/**
 * @param {{ socios: Array<{clienteId:number, nombre:string, telefono:string, ci:string,
 *   sexo:string, fechaNacimiento:string|null, planes:string[]}>,
 *   fechaCorte: string }} args
 */
function armarPerfil({ socios, fechaCorte }) {
  const porSexo = { F: 0, M: 0, sinDato: 0 };
  const porEdad = new Map(RANGOS.map((r) => [r, filaVacia({ rango: r })]));
  const porPlan = new Map();
  const edadesValidas = [];
  const aCorregir = [];

  for (const s of socios || []) {
    const sexo = sexoNormalizado(s.sexo);
    const edad = edadEn(s.fechaNacimiento, fechaCorte);
    const rango = rangoDeEdad(edad);

    porSexo[sexo] += 1;
    const fe = porEdad.get(rango);
    fe[sexo] += 1;
    fe.total += 1;
    for (const plan of new Set(s.planes || [])) {
      if (!porPlan.has(plan)) porPlan.set(plan, filaVacia({ plan }));
      const fp = porPlan.get(plan);
      fp[sexo] += 1;
      fp.total += 1;
    }

    if (rango !== "Sin fecha" && rango !== "Fecha inválida") edadesValidas.push(edad);

    const problemas = [];
    if (sexo === "sinDato") problemas.push("sin sexo");
    if (rango === "Sin fecha") problemas.push("sin fecha de nacimiento");
    if (rango === "Fecha inválida") {
      problemas.push(`fecha de nacimiento inválida (${ddmmaaaa(s.fechaNacimiento)})`);
    }
    if (problemas.length) {
      aCorregir.push({
        clienteId: s.clienteId,
        nombre: s.nombre,
        telefono: s.telefono || "",
        ci: s.ci || "",
        problemas,
      });
    }
  }

  const total = (socios || []).length;
  return {
    fechaCorte,
    total,
    porSexo,
    porEdad: RANGOS.map((r) => porEdad.get(r)),
    edadPromedio: edadesValidas.length
      ? Number(
          (edadesValidas.reduce((a, b) => a + b, 0) / edadesValidas.length).toFixed(1)
        )
      : null,
    porPlan: [...porPlan.values()].sort(
      (a, b) => b.total - a.total || a.plan.localeCompare(b.plan)
    ),
    conDatosCompletos: total - aCorregir.length,
    aCorregir: aCorregir.sort((a, b) => a.nombre.localeCompare(b.nombre)),
  };
}

module.exports = {
  RANGOS,
  EDAD_MIN,
  EDAD_MAX,
  SIN_FECHA_HASTA,
  fechaDeCorte,
  edadEn,
  rangoDeEdad,
  sexoNormalizado,
  armarPerfil,
};
