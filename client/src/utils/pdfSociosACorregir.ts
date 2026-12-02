/**
 * PDF "Socios con datos a corregir" (reporte Perfil de los socios).
 *
 * Es la lista de trabajo para recepción: imprimirla, preguntarle a cada
 * socio cuando viene y cargar el dato en Clientes → Editar. La última
 * columna queda vacía para tildar a mano.
 */
import { loadPdf } from "./lazyPdf";
import type { ReportePerfilSociosResponse } from "../services/reportes.service";

const ddmmaaaa = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");

export async function generarPDFSociosACorregir(
  perfil: ReportePerfilSociosResponse,
) {
  const { jsPDF, autoTable } = await loadPdf();
  const doc = new jsPDF();
  const corte = ddmmaaaa(perfil.fechaCorte);

  doc.setFontSize(16);
  doc.text("Socios con datos a corregir", 14, 18);
  doc.setFontSize(10);
  doc.text(
    `Socios activos al ${corte}: ${perfil.aCorregir.length} de ${perfil.total} con sexo o fecha de nacimiento faltante o inválida.`,
    14,
    25,
    { maxWidth: 182 },
  );
  doc.setFontSize(9);
  doc.text(
    "Cargar en Clientes > Editar (buscar por nombre o cédula). La fecha de nacimiento es la de la persona, no la de hoy.",
    14,
    31,
    { maxWidth: 182 },
  );

  autoTable(doc, {
    head: [["#", "Socio", "Cédula", "Teléfono", "Qué falta", "Listo"]],
    body: perfil.aCorregir.map((s, i) => [
      String(i + 1),
      s.nombre,
      s.ci || "-",
      s.telefono || "-",
      s.problemas.join(", "),
      "",
    ]),
    startY: 36,
    theme: "grid",
    headStyles: { fillColor: [37, 99, 235], fontSize: 8 },
    styles: { fontSize: 8 },
    margin: { left: 10, right: 10 },
    columnStyles: {
      0: { cellWidth: 8, halign: "right" },
      2: { cellWidth: 20 },
      3: { cellWidth: 24 },
      5: { cellWidth: 12 },
    },
  });

  const nombre = `socios_datos_a_corregir_${perfil.fechaCorte}.pdf`;
  doc.save(nombre);
}
