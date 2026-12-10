import React, { useMemo, useState, useEffect, useRef } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { usePermiso } from "../../hooks/usePermiso";
import BotonTicketCierre from "../../components/common/Button/BotonTicketCierre";
import { PermissionDenied } from "../../components/common/ui";
import ListaRecuperar from "../../components/reportes/ListaRecuperar";
import { loadPdf } from "../../utils/lazyPdf";
import api from "../../services/api";
import { formatMiles, formatDateLocal, todayLocalISO } from "../../utils/utils";
import { getAllClientesSinPaginacion } from "../../services/clientes.service";
import {
  getReporteMovimientosProductos,
  getReporteMasVendidos,
  type ProductoMovimientoRow,
  type ProductoMasVendidoRow,
} from "../../services/productos.service";
import { getRegistrosDiariosCajaPorRango } from "../../services/registros.service";
import {
  buildResumenesCierre,
  type ResumenCierre,
  diaOperativoStr,
  formatDateDDMMYYYY,
  leyendaDiaOperativo,
  toLocalDateStr,
} from "../../utils/cierreCaja";
import {
  desglosarIngresos,
  desgloseVacio,
  sumarDesgloses,
  ORIGENES,
  type ControlEfectivo,
  type DesgloseIngresos,
} from "../../utils/cajaOrigen";
import { getSuscripcionesProximasAVencer } from "../../services/suscripciones.service";
import { getReporteCobranza } from "../../services/pagos.service";
import {
  getResumenLocal,
  getSociosRecuperar,
  getIngresosPorPlan,
  getControlCajaUsuarios,
} from "../../services/reportes.service";
import { generarPDFResumenLocal } from "../../utils/pdfResumenLocal";
import {
  getRankingAsistencia,
  type RankingAsistenciaRow,
} from "../../services/asistencia.service";

interface SuscripcionProximaVencer {
  SuscripcionId: number;
  ClienteId: number;
  ClienteNombre: string;
  ClienteApellido: string;
  PlanNombre: string;
  PlanPrecio: number;
  SuscripcionFechaInicio: string;
  SuscripcionFechaFin: string;
  SuscripcionEstado: string;
  EstadoPago: "PAGADA" | "PENDIENTE";
}

interface CobranzaPeriodoRow {
  periodo: string;
  cantidad: number;
  contado: number;
  pos: number;
  transferencia: number;
  total: number;
}

interface DeudaCliente {
  ClienteId: number;
  Cliente: string;
  TotalVentas: number;
  TotalEntregado: number;
  Saldo: number;
}

interface Cliente {
  ClienteId: number;
  ClienteNombre: string;
  ClienteApellido: string;
  ClienteRUC: string;
}

interface Pago {
  VentaCreditoPagoId: number;
  VentaCreditoPagoFecha: string;
  VentaCreditoPagoMonto: number;
}

interface Venta {
  VentaId: number;
  VentaFecha: string;
  VentaTipo: string;
  Total: number;
  VentaEntrega: number;
  SaldoPendiente: number;
  Pagos: Pago[];
  AlmacenNombre: string;
  UsuarioNombre: string;
  ClienteNombre?: string;
  ClienteApellido?: string;
  UsuarioId?: string;
  VentaUsuario?: string;
}

interface ReporteData {
  cliente: {
    ClienteId: number;
    ClienteNombre: string;
    ClienteApellido: string;
    ClienteRUC: string;
  };
  fechaDesde: string;
  fechaHasta: string;
  ventas: Venta[];
}

interface ProductoAlmacenStock {
  AlmacenNombre: string;
  ProductoAlmacenStock: number;
  ProductoAlmacenStockUnitario: number;
}

interface ProductoStockReporte {
  ProductoId: number;
  ProductoCodigo: string;
  ProductoNombre: string;
  ProductoCantidadCaja: number;
  ProductoPrecioPromedio: number;
  ProductoPrecioVenta: number;
  ProductoStock: number;
  ProductoStockUnitario: number;
  productoAlmacen: ProductoAlmacenStock[];
}

function getHoyISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Detalle del control de efectivo de un cierre: qué movimientos componen el
// efectivo esperado, agrupados por origen, para buscar dónde está la diferencia.
function DetalleEfectivo({ control }: { control: ControlEfectivo }) {
  const grupos = [
    ...ORIGENES.filter(
      (o) => o.key !== "otros" || control.porOrigen.otros.movimientos.length > 0,
    ).map((o) => ({
      titulo: `+ Efectivo ${o.label}`,
      ...control.porOrigen[o.key],
    })),
    { titulo: "− Egresos", ...control.egresos },
  ];
  const fila = "flex justify-between gap-4";
  return (
    <div className="max-w-xl text-xs">
      <div className={`${fila} text-slate-600 mb-2`}>
        <span>Apertura</span>
        <span className="font-mono">{formatMiles(control.apertura)}</span>
      </div>
      {grupos.map((g) => (
        <div key={g.titulo} className="mb-2">
          <div className={`${fila} font-semibold text-slate-800`}>
            <span>{g.titulo}</span>
            <span className="font-mono">{formatMiles(g.total)}</span>
          </div>
          {g.movimientos.length === 0 ? (
            <p className="pl-4 text-slate-400">Sin movimientos</p>
          ) : (
            g.movimientos.map((m) => (
              <div key={m.id} className={`${fila} pl-4 text-slate-600`}>
                <span>
                  <span className="text-slate-400">#{m.id}</span> {m.detalle}
                </span>
                <span className="font-mono">{formatMiles(m.monto)}</span>
              </div>
            ))
          )}
        </div>
      ))}
      <div className={`${fila} border-t border-slate-300 pt-1 font-semibold text-slate-800`}>
        <span>Efectivo esperado</span>
        <span className="font-mono">{formatMiles(control.esperado)}</span>
      </div>
      <div className={`${fila} text-slate-600`}>
        <span>Cierre declarado</span>
        <span className="font-mono">{formatMiles(control.declarado)}</span>
      </div>
      <div
        className={`${fila} font-semibold ${control.diferencia > 0 ? "text-red-700" : control.diferencia < 0 ? "text-amber-700" : "text-slate-800"}`}
      >
        <span>
          {control.diferencia > 0 ? "Faltante" : control.diferencia < 0 ? "Sobrante" : "Sin diferencia"}
        </span>
        <span className="font-mono">{formatMiles(Math.abs(control.diferencia))}</span>
      </div>
    </div>
  );
}

const PAGE_SIZE = 25;

const ReportesPage: React.FC = () => {
  const puedeLeer = usePermiso("REPORTES", "leer");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [clienteSeleccionado, setClienteSeleccionado] = useState<string>("TODOS");
  const [fechaDesde, setFechaDesde] = useState(() => {
    const hoy = new Date();
    const primerDiaMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    return primerDiaMes.toISOString().split("T")[0];
  });
  const [fechaHasta, setFechaHasta] = useState(() => {
    const hoy = new Date();
    return hoy.toISOString().split("T")[0];
  });

  const [resumenesCierre, setResumenesCierre] = useState<ResumenCierre[]>([]);
  // Hora de corte del día de trabajo con que se armó el último cierre por
  // rango (la manda el backend); se usa en la leyenda del PDF.
  const [horaCorteCierre, setHoraCorteCierre] = useState(0);
  const [paginaCierre, setPaginaCierre] = useState(1);
  const [fechaDesdeCierre, setFechaDesdeCierre] = useState(() => getHoyISO());
  const [fechaHastaCierre, setFechaHastaCierre] = useState(() => getHoyISO());
  // Cierre desplegado en la tabla (muestra sus movimientos en efectivo).
  const [cierreAbierto, setCierreAbierto] = useState<string | null>(null);

  // Estado del reporte "Productos vendidos y comprados"
  const [fechaDesdeMov, setFechaDesdeMov] = useState(() => {
    const hoy = new Date();
    const primerDiaMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    return primerDiaMes.toISOString().split("T")[0];
  });
  const [fechaHastaMov, setFechaHastaMov] = useState(() => getHoyISO());

  // Estado del reporte "Productos más vendidos"
  const [fechaDesdeTop, setFechaDesdeTop] = useState(() => {
    const hoy = new Date();
    const primerDiaMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    return primerDiaMes.toISOString().split("T")[0];
  });
  const [fechaHastaTop, setFechaHastaTop] = useState(() => getHoyISO());

  // Cuál tarjeta de reporte está abierta en modal (slug del reporte) o null
  const [reporteActivo, setReporteActivo] = useState<string | null>(null);

  // Accesibilidad del modal de reporte: cerrar con Escape (salvo mientras carga)
  // + atrapar el foco.
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(!!reporteActivo, dialogRef);
  useEffect(() => {
    if (!reporteActivo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) setReporteActivo(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [reporteActivo, loading]);

  // Suscripciones próximas a vencer
  const [diasProximas, setDiasProximas] = useState(30);

  // Cobranza por período
  const [fechaDesdeCobranza, setFechaDesdeCobranza] = useState(() => {
    const hoy = new Date();
    const primerDiaMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    return primerDiaMes.toISOString().split("T")[0];
  });
  const [fechaHastaCobranza, setFechaHastaCobranza] = useState(() => getHoyISO());
  const [agruparCobranzaPor, setAgruparCobranzaPor] = useState<"dia" | "semana" | "mes">("dia");

  // Ranking de asistencia
  const [fechaDesdeRank, setFechaDesdeRank] = useState(() => {
    const hoy = new Date();
    const primerDiaMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    return primerDiaMes.toISOString().split("T")[0];
  });
  const [fechaHastaRank, setFechaHastaRank] = useState(() => getHoyISO());
  const [limitRank, setLimitRank] = useState(20);

  // Socios para recuperar (vencidos sin renovar)
  const [diasDesdeRecuperar, setDiasDesdeRecuperar] = useState(1);
  const [diasHastaRecuperar, setDiasHastaRecuperar] = useState(60);
  // Lista en pantalla para contactar por WhatsApp (rango con que se pidió).
  const [listaRecuperar, setListaRecuperar] = useState<{
    desde: number;
    hasta: number;
  } | null>(null);

  // Ingresos por plan
  const [fechaDesdePlan, setFechaDesdePlan] = useState(
    () => `${todayLocalISO().slice(0, 8)}01`,
  );
  const [fechaHastaPlan, setFechaHastaPlan] = useState(() => todayLocalISO());

  // Control de caja por usuario
  const [fechaDesdeControl, setFechaDesdeControl] = useState(
    () => `${todayLocalISO().slice(0, 8)}01`,
  );
  const [fechaHastaControl, setFechaHastaControl] = useState(() =>
    todayLocalISO(),
  );

  // Resumen por local (Gimnasio / Salón / total general)
  const [fechaDesdeLocal, setFechaDesdeLocal] = useState(() => {
    const hoy = new Date();
    const primerDiaMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    return primerDiaMes.toISOString().split("T")[0];
  });
  const [fechaHastaLocal, setFechaHastaLocal] = useState(() => getHoyISO());

  // Ingresos por origen (Gimnasio / Productos)
  const [fechaDesdeOrigen, setFechaDesdeOrigen] = useState(() => {
    const hoy = new Date();
    const primerDiaMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    return primerDiaMes.toISOString().split("T")[0];
  });
  const [fechaHastaOrigen, setFechaHastaOrigen] = useState(() => getHoyISO());
  const [agruparOrigenPor, setAgruparOrigenPor] = useState<"dia" | "semana" | "mes">("dia");

  const totalPaginasCierre = Math.max(
    1,
    Math.ceil(resumenesCierre.length / PAGE_SIZE),
  );
  const resumenesPaginados = useMemo(() => {
    const from = (paginaCierre - 1) * PAGE_SIZE;
    return resumenesCierre.slice(from, from + PAGE_SIZE);
  }, [resumenesCierre, paginaCierre]);

  // "Otros" (cancha, etc.) sólo se muestra si algún cierre del período lo tuvo.
  const hayOtrosCierre = useMemo(
    () => resumenesCierre.some((r) => r.control.porOrigen.otros.total > 0),
    [resumenesCierre],
  );

  const totalesGeneralesCierre = useMemo(() => {
    return resumenesCierre.reduce(
      (acc, r) => ({
        apertura: acc.apertura + r.apertura,
        cierre: acc.cierre + r.cierre,
        egresos: acc.egresos + r.egresos,
        ingresos: acc.ingresos + r.ingresos,
        efectivoGimnasio: acc.efectivoGimnasio + r.control.porOrigen.gimnasio.total,
        efectivoProductos: acc.efectivoProductos + r.control.porOrigen.productos.total,
        efectivoOtros: acc.efectivoOtros + r.control.porOrigen.otros.total,
        ingresosPOS: acc.ingresosPOS + r.ingresosPOS,
        ingresosVoucher: acc.ingresosVoucher + r.ingresosVoucher,
        ingresosTransfer: acc.ingresosTransfer + r.ingresosTransfer,
        totalIngresos: acc.totalIngresos + r.totalIngresos,
        diferencia: acc.diferencia + r.diferencia,
      }),
      {
        apertura: 0,
        cierre: 0,
        egresos: 0,
        ingresos: 0,
        efectivoGimnasio: 0,
        efectivoProductos: 0,
        efectivoOtros: 0,
        ingresosPOS: 0,
        ingresosVoucher: 0,
        ingresosTransfer: 0,
        totalIngresos: 0,
        diferencia: 0,
      },
    );
  }, [resumenesCierre]);

  useEffect(() => {
    const cargarClientes = async () => {
      try {
        const response = await getAllClientesSinPaginacion();
        const todosLosClientes = response.data || [];
        const clientesOrdenados = todosLosClientes.sort(
          (a: Cliente, b: Cliente) =>
            a.ClienteNombre.localeCompare(b.ClienteNombre),
        );
        setClientes(clientesOrdenados);
      } catch (error) {
        console.error("Error al cargar clientes:", error);
      }
    };
    cargarClientes();
  }, []);

  if (!puedeLeer) return <PermissionDenied resource="los reportes" />;

  // Función para formatear fecha de aaaa-mm-dd a dd-mm-aaaa
  const formatearFecha = (fecha: string): string => {
    const [año, mes, dia] = fecha.split("-");
    return `${dia}/${mes}/${año}`;
  };

  // Formatea fecha y hora de un datetime ISO para reportes (dd/mm/aaaa HH:mm)
  const formatearFechaHora = (fechaStr: string): string => {
    const d = new Date(fechaStr);
    if (isNaN(d.getTime())) return fechaStr;
    const dia = String(d.getDate()).padStart(2, "0");
    const mes = String(d.getMonth() + 1).padStart(2, "0");
    const año = d.getFullYear();
    const h = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${dia}/${mes}/${año} ${h}:${min}`;
  };

  const handleGenerarPDF = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get("/venta/pendientes");
      const deudas: DeudaCliente[] = res.data.data || [];
      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF();
      doc.setFontSize(18);
      doc.text("Créditos Pendientes a Cobrar", 14, 18);
      let y = 28;
      let totalGeneral = 0;
      const rows = deudas.map((d) => [
        d.ClienteId,
        d.Cliente,
        formatMiles(d.TotalVentas),
        formatMiles(d.TotalEntregado),
        formatMiles(d.Saldo),
      ]);
      autoTable(doc, {
        head: [["CLIENTE ID", "CLIENTE", "TOTAL", "ENTREGA", "SALDO"]],
        body: rows,
        startY: y,
        theme: "grid",
        headStyles: { fillColor: [22, 163, 74] },
        styles: { fontSize: 11 },
        margin: { left: 14, right: 14 },
      });
      y =
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY + 12; // Más espacio
      totalGeneral = deudas.reduce((acc, d) => acc + Number(d.Saldo), 0);
      doc.setFontSize(14);
      doc.text(`TOTAL GENERAL: Gs. ${formatMiles(totalGeneral)}`, 14, y);
      doc.save("creditos_pendientes.pdf");
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      setError("Error al generar el PDF de deudas pendientes");
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarReporteVentas = async () => {
    if (!fechaDesde || !fechaHasta) {
      setError("Debes seleccionar ambas fechas");
      return;
    }

    if (new Date(fechaDesde) > new Date(fechaHasta)) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await api.get("/venta/reporte", {
        params: {
          clienteId: clienteSeleccionado,
          fechaDesde,
          fechaHasta,
        },
      });

      const reporte: ReporteData = res.data.data;
      const esTodos = clienteSeleccionado.toUpperCase() === "TODOS";

      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF({ orientation: esTodos ? "landscape" : "portrait" });
      let y = 20;

      // Título
      doc.setFontSize(18);
      doc.text("Reporte de Ventas por Cliente", 14, y);
      y += 10;

      // Información del cliente o TODOS
      doc.setFontSize(12);
      doc.text(
        `Cliente: ${reporte.cliente.ClienteNombre} ${reporte.cliente.ClienteApellido}`.trim() || "TODOS",
        14,
        y,
      );
      y += 6;
      if (reporte.cliente.ClienteRUC) {
        doc.text(`RUC: ${reporte.cliente.ClienteRUC}`, 14, y);
        y += 6;
      }
      doc.text(
        `Período: ${formatearFecha(fechaDesde)} al ${formatearFecha(
          fechaHasta,
        )}`,
        14,
        y,
      );
      y += 10;

      // Totales por tipo de venta
      let totalVentas = 0;
      let totalSaldoPendiente = 0;
      let totalEfectivo = 0;
      let totalPOS = 0;
      let totalTransfer = 0;
      let totalCredito = 0;

      const ventasRows: string[][] = [];

      reporte.ventas.forEach((venta) => {
        const tipoVenta =
          venta.VentaTipo === "CO"
            ? "Contado"
            : venta.VentaTipo === "CR"
              ? "Crédito"
              : venta.VentaTipo === "PO"
                ? "POS"
                : venta.VentaTipo === "TR"
                  ? "Transfer"
                  : venta.VentaTipo;

        const fechaVenta = formatearFechaHora(venta.VentaFecha);
        const clienteNombre = [venta.ClienteNombre, venta.ClienteApellido]
          .filter(Boolean)
          .join(" ")
          .trim() || "-";
        const usuarioId = String(venta.UsuarioId ?? venta.VentaUsuario ?? "").trim() || "-";

        totalVentas += Number(venta.Total);
        if (venta.VentaTipo === "CO") totalEfectivo += Number(venta.Total);
        else if (venta.VentaTipo === "PO") totalPOS += Number(venta.Total);
        else if (venta.VentaTipo === "TR") totalTransfer += Number(venta.Total);
        else if (venta.VentaTipo === "CR") {
          totalCredito += Number(venta.Total);
          totalSaldoPendiente += Number(venta.SaldoPendiente);
        }

        if (esTodos) {
          ventasRows.push([
            venta.VentaId.toString(),
            clienteNombre,
            fechaVenta,
            tipoVenta,
            formatMiles(venta.Total),
            venta.VentaTipo === "CR" ? formatMiles(venta.SaldoPendiente) : "-",
            usuarioId,
          ]);
        } else {
          ventasRows.push([
            venta.VentaId.toString(),
            fechaVenta,
            tipoVenta,
            formatMiles(venta.Total),
            venta.VentaTipo === "CR" ? formatMiles(venta.SaldoPendiente) : "-",
            usuarioId,
          ]);
        }

        // Si es crédito y tiene pagos, agregar información de pagos
        if (venta.VentaTipo === "CR" && venta.Pagos && venta.Pagos.length > 0) {
          venta.Pagos.forEach((pago) => {
            const fechaPago = formatearFechaHora(pago.VentaCreditoPagoFecha);
            if (esTodos) {
              ventasRows.push(["", "", fechaPago, `  Pago ${pago.VentaCreditoPagoId}`, formatMiles(pago.VentaCreditoPagoMonto), "", ""]);
            } else {
              ventasRows.push(["", fechaPago, `  Pago ${pago.VentaCreditoPagoId}`, formatMiles(pago.VentaCreditoPagoMonto), "", ""]);
            }
          });
        }
      });

      const tableHead = esTodos
        ? [["ID", "CLIENTE", "FECHA", "TIPO", "TOTAL", "SALDO PEND.", "USUARIO"]]
        : [["ID", "FECHA", "TIPO", "TOTAL", "SALDO PEND.", "USUARIO"]];

      const columnStyles: Record<number, { cellWidth: number }> = esTodos
        ? {
            0: { cellWidth: 18 },
            1: { cellWidth: 45 },
            2: { cellWidth: 28 },
            3: { cellWidth: 28 },
            4: { cellWidth: 32 },
            5: { cellWidth: 35 },
            6: { cellWidth: 25 },
          }
        : {
            0: { cellWidth: 18 },
            1: { cellWidth: 28 },
            2: { cellWidth: 28 },
            3: { cellWidth: 32 },
            4: { cellWidth: 35 },
            5: { cellWidth: 25 },
          };

      autoTable(doc, {
        head: tableHead,
        body: ventasRows,
        startY: y,
        theme: "grid",
        headStyles: { fillColor: [22, 163, 74] },
        styles: { fontSize: esTodos ? 9 : 10 },
        margin: { left: 14, right: 14 },
        columnStyles,
      });

      y =
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY + 10;

      // Totales generales y por tipo (como Reporte de cierre de caja)
      doc.setFontSize(12);
      doc.text("TOTALES", 14, y);
      y += 6;
      doc.setFontSize(10);
      doc.text(`Total Ventas: Gs. ${formatMiles(totalVentas)}`, 14, y);
      y += 6;
      doc.text(
        `Efectivo: ${formatMiles(totalEfectivo)} | POS: ${formatMiles(totalPOS)} | Transfer: ${formatMiles(totalTransfer)} | Crédito: ${formatMiles(totalCredito)}`,
        14,
        y,
      );
      y += 6;
      if (totalSaldoPendiente > 0) {
        doc.text(
          `Total Saldo Pendiente: Gs. ${formatMiles(totalSaldoPendiente)}`,
          14,
          y,
        );
      }

      const nombreArchivo = `reporte_ventas_${esTodos ? "todos" : reporte.cliente.ClienteId}_${fechaDesde}_${fechaHasta}.pdf`;
      doc.save(nombreArchivo);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      const error = err as { response?: { data?: { message?: string } } };
      setError(
        error.response?.data?.message ||
          "Error al generar el reporte de ventas",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarReporteStock = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get("/productos/reporte-stock");
      const data = res.data?.data;
      const productos: ProductoStockReporte[] = Array.isArray(data?.productos)
        ? data.productos
        : [];

      // Para cada producto calculo:
      //   totalUnidades  = stockCajas * cantCaja + stockUnitario
      //   precioUnitario = precioPromedio / cantCaja (si cantCaja > 0)
      //   valorStock     = stockCajas * precioPromedio +
      //                    stockUnitario * precioUnitario
      // Solo se listan productos con stock > 0, ordenados por valor DESC.
      const enriquecidos = productos
        .map((p) => {
          const cantCaja = Number(p.ProductoCantidadCaja) || 0;
          const stockCajas = Number(p.ProductoStock) || 0;
          const stockUni = Number(p.ProductoStockUnitario) || 0;
          const precioCajaCosto = Number(p.ProductoPrecioPromedio) || 0;
          const precioUniCosto =
            cantCaja > 0 ? precioCajaCosto / cantCaja : 0;
          const totalUnidades = stockCajas * cantCaja + stockUni;
          const valorStock =
            stockCajas * precioCajaCosto + stockUni * precioUniCosto;
          return {
            p,
            cantCaja,
            stockCajas,
            stockUni,
            totalUnidades,
            precioCajaCosto,
            precioUniCosto,
            valorStock,
          };
        })
        .filter((r) => r.totalUnidades > 0)
        .sort((a, b) => b.valorStock - a.valorStock);

      const capitalTotal = enriquecidos.reduce((acc, r) => acc + r.valorStock, 0);
      const totalCajas = enriquecidos.reduce((acc, r) => acc + r.stockCajas, 0);
      const totalUnidadesSueltas = enriquecidos.reduce(
        (acc, r) => acc + r.stockUni,
        0,
      );

      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF({ orientation: "landscape" });
      let y = 18;

      doc.setFontSize(16);
      doc.text("Reporte de stock valorizado", 14, y);
      y += 7;
      doc.setFontSize(10);
      doc.text(
        `Generado: ${formatDateLocal(todayLocalISO())} — ${enriquecidos.length} producto(s) con stock`,
        14,
        y,
      );
      y += 4;

      if (enriquecidos.length === 0) {
        doc.setFontSize(11);
        doc.text("No hay productos con stock.", 14, y + 8);
      } else {
        const tableRows: (string | { content: string; styles?: object })[][] = [];
        enriquecidos.forEach((r, idx) => {
          const { p } = r;
          tableRows.push([
            String(idx + 1),
            String(p.ProductoCodigo ?? ""),
            String(p.ProductoNombre ?? ""),
            r.cantCaja ? String(r.cantCaja) : "-",
            `${formatMiles(r.stockCajas)} cj / ${formatMiles(r.stockUni)} un`,
            formatMiles(r.totalUnidades),
            formatMiles(r.precioCajaCosto),
            formatMiles(r.valorStock),
          ]);
          (p.productoAlmacen || [])
            .filter(
              (pa) =>
                (pa.ProductoAlmacenStock ?? 0) > 0 ||
                (pa.ProductoAlmacenStockUnitario ?? 0) > 0,
            )
            .forEach((pa) => {
              tableRows.push([
                "",
                "",
                {
                  content: `   · ${pa.AlmacenNombre ?? ""}`,
                  styles: { textColor: [90, 90, 90], fontStyle: "italic" },
                },
                "",
                {
                  content: `${formatMiles(pa.ProductoAlmacenStock ?? 0)} cj / ${formatMiles(pa.ProductoAlmacenStockUnitario ?? 0)} un`,
                  styles: { textColor: [90, 90, 90], fontStyle: "italic" },
                },
                "",
                "",
                "",
              ]);
            });
        });

        autoTable(doc, {
          head: [
            [
              "#",
              "Código",
              "Producto",
              "Cant. caja",
              "Stock (cj/un)",
              "Total unid.",
              "P. costo caja",
              "Valor stock",
            ],
          ],
          body: tableRows,
          startY: y + 4,
          theme: "grid",
          headStyles: { fillColor: [29, 78, 216], fontSize: 9 },
          styles: { fontSize: 8 },
          margin: { left: 14, right: 14 },
          columnStyles: {
            0: { cellWidth: 10, halign: "right" },
            1: { cellWidth: 32 },
            2: { cellWidth: "auto" },
            3: { cellWidth: 18, halign: "right" },
            4: { cellWidth: 34, halign: "right" },
            5: { cellWidth: 22, halign: "right" },
            6: { cellWidth: 28, halign: "right" },
            7: { cellWidth: 32, halign: "right" },
          },
        });

        y =
          (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
            .finalY + 10;

        const pageHeight = doc.internal.pageSize.getHeight();
        if (y > pageHeight - 40) {
          doc.addPage();
          y = 18;
        }

        doc.setFontSize(13);
        doc.text("RESUMEN", 14, y);
        y += 7;
        doc.setFontSize(10);
        doc.text(
          `Productos con stock: ${enriquecidos.length}`,
          14,
          y,
        );
        y += 6;
        doc.text(
          `Total cajas: ${formatMiles(totalCajas)} cj — Total unidades sueltas: ${formatMiles(totalUnidadesSueltas)} un`,
          14,
          y,
        );
        y += 8;
        doc.setFontSize(14);
        doc.setFont("helvetica", "bold");
        doc.text(
          `CAPITAL INMOVILIZADO EN STOCK: Gs. ${formatMiles(capitalTotal)}`,
          14,
          y,
        );
        doc.setFont("helvetica", "normal");
      }

      const nombreArchivo = `reporte_stock_${new Date()
        .toISOString()
        .slice(0, 10)}.pdf`;
      doc.save(nombreArchivo);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      const error = err as { response?: { data?: { message?: string } } };
      setError(
        error.response?.data?.message || "Error al generar el reporte de stock",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarReporteMovimientos = async () => {
    if (!fechaDesdeMov || !fechaHastaMov) {
      setError("Debes seleccionar ambas fechas");
      return;
    }
    if (new Date(fechaDesdeMov) > new Date(fechaHastaMov)) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await getReporteMovimientosProductos(
        fechaDesdeMov,
        fechaHastaMov,
      );
      const productos: ProductoMovimientoRow[] = data?.productos ?? [];

      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF({ orientation: "landscape" });
      let y = 18;

      // Título y período
      doc.setFontSize(16);
      doc.text("Reporte de productos vendidos y comprados", 14, y);
      y += 7;
      doc.setFontSize(10);
      doc.text(
        `Período: ${formatearFecha(fechaDesdeMov)} al ${formatearFecha(fechaHastaMov)}`,
        14,
        y,
      );
      y += 6;

      if (productos.length === 0) {
        doc.setFontSize(11);
        doc.text("Sin movimientos en el período seleccionado.", 14, y + 6);
      } else {
        // Formatea "5 cj / 12 un". Si una parte es 0, igual se muestra para
        // mantener alineación visual entre filas.
        const fmtCjUn = (cajas: number, unidades: number) =>
          `${formatMiles(cajas)} cj / ${formatMiles(unidades)} un`;

        // Filas: una por producto
        const rows = productos.map((p) => {
          const ganancia = p.MontoVendido - p.CostoVendido;
          const margen =
            p.MontoVendido > 0 ? (ganancia / p.MontoVendido) * 100 : 0;
          return [
            String(p.ProductoCodigo ?? ""),
            String(p.ProductoNombre ?? ""),
            fmtCjUn(p.CantidadVendidaCajas, p.CantidadVendidaUnidades),
            fmtCjUn(p.CantidadCompradaCajas, p.CantidadCompradaUnidades),
            formatMiles(p.MontoVendido),
            formatMiles(p.CostoVendido),
            formatMiles(ganancia),
            `${margen.toFixed(1)}%`,
          ];
        });

        autoTable(doc, {
          head: [
            [
              "Código",
              "Producto",
              "Cant. vend. (cj/un)",
              "Cant. comp. (cj/un)",
              "Monto venta",
              "Costo venta",
              "Ganancia",
              "Margen",
            ],
          ],
          body: rows,
          startY: y + 2,
          theme: "grid",
          headStyles: { fillColor: [29, 78, 216], fontSize: 9 }, // brand-700
          styles: { fontSize: 8 },
          margin: { left: 14, right: 14 },
          columnStyles: {
            0: { cellWidth: 22 },
            1: { cellWidth: "auto" },
            2: { cellWidth: 32, halign: "right" },
            3: { cellWidth: 32, halign: "right" },
            4: { cellWidth: 28, halign: "right" },
            5: { cellWidth: 28, halign: "right" },
            6: { cellWidth: 28, halign: "right" },
            7: { cellWidth: 18, halign: "right" },
          },
        });

        y =
          (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
            .finalY + 10;

        // Totales generales
        const totales = productos.reduce(
          (acc, p) => {
            acc.cantidadVendidaCajas += p.CantidadVendidaCajas;
            acc.cantidadVendidaUnidades += p.CantidadVendidaUnidades;
            acc.cantidadCompradaCajas += p.CantidadCompradaCajas;
            acc.cantidadCompradaUnidades += p.CantidadCompradaUnidades;
            acc.montoVendido += p.MontoVendido;
            acc.costoVendido += p.CostoVendido;
            acc.montoComprado += p.MontoComprado;
            return acc;
          },
          {
            cantidadVendidaCajas: 0,
            cantidadVendidaUnidades: 0,
            cantidadCompradaCajas: 0,
            cantidadCompradaUnidades: 0,
            montoVendido: 0,
            costoVendido: 0,
            montoComprado: 0,
          },
        );
        const gananciaTotal = totales.montoVendido - totales.costoVendido;
        const margenPromedio =
          totales.montoVendido > 0
            ? (gananciaTotal / totales.montoVendido) * 100
            : 0;

        // Si no entra el resumen en la página actual, salto a una nueva
        const pageHeight = doc.internal.pageSize.getHeight();
        if (y > pageHeight - 60) {
          doc.addPage();
          y = 18;
        }

        doc.setFontSize(13);
        doc.text("RESUMEN GENERAL", 14, y);
        y += 7;
        doc.setFontSize(10);
        doc.text(
          `Productos con movimiento     : ${productos.length}`,
          14,
          y,
        );
        y += 6;
        doc.text(
          `Cantidad vendida (cj / un)   : ${formatMiles(totales.cantidadVendidaCajas)} cj / ${formatMiles(totales.cantidadVendidaUnidades)} un`,
          14,
          y,
        );
        y += 6;
        doc.text(
          `Cantidad comprada (cj / un)  : ${formatMiles(totales.cantidadCompradaCajas)} cj / ${formatMiles(totales.cantidadCompradaUnidades)} un`,
          14,
          y,
        );
        y += 6;
        doc.text(
          `Monto total ventas       : Gs. ${formatMiles(totales.montoVendido)}`,
          14,
          y,
        );
        y += 6;
        doc.text(
          `Costo total ventas       : Gs. ${formatMiles(totales.costoVendido)}`,
          14,
          y,
        );
        y += 6;
        doc.text(
          `Monto total compras      : Gs. ${formatMiles(totales.montoComprado)}`,
          14,
          y,
        );
        y += 6;
        doc.setFontSize(11);
        doc.text(
          `Ganancia total           : Gs. ${formatMiles(gananciaTotal)}   |   Margen promedio: ${margenPromedio.toFixed(1)}%`,
          14,
          y,
        );
      }

      const nombreArchivo = `reporte_movimientos_productos_${fechaDesdeMov}_${fechaHastaMov}.pdf`;
      doc.save(nombreArchivo);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      const e = err as { message?: string };
      setError(
        e?.message || "Error al generar el reporte de productos vendidos/comprados",
      );
    } finally {
      setLoading(false);
    }
  };

  // Convierte un total de unidades a "cajas + unidades" usando cantidadCaja.
  // Ej: 15 unidades con cantidadCaja=12 → 1 caja y 3 unidades.
  const dividirEnCajasYUnidades = (
    totalUnidades: number,
    cantidadCaja: number,
  ): { cajas: number; unidades: number } => {
    if (!cantidadCaja || cantidadCaja <= 0) {
      return { cajas: 0, unidades: Math.trunc(totalUnidades) };
    }
    const total = Math.trunc(totalUnidades);
    const cajas = Math.trunc(total / cantidadCaja);
    const unidades = total - cajas * cantidadCaja;
    return { cajas, unidades };
  };

  const handleGenerarReporteMasVendidos = async () => {
    if (!fechaDesdeTop || !fechaHastaTop) {
      setError("Debes seleccionar ambas fechas");
      return;
    }
    if (new Date(fechaDesdeTop) > new Date(fechaHastaTop)) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await getReporteMasVendidos(fechaDesdeTop, fechaHastaTop);
      const productos: ProductoMasVendidoRow[] = data?.productos ?? [];

      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF({ orientation: "landscape" });
      let y = 18;

      doc.setFontSize(16);
      doc.text("Reporte de productos más vendidos", 14, y);
      y += 7;
      doc.setFontSize(10);
      doc.text(
        `Período: ${formatearFecha(fechaDesdeTop)} al ${formatearFecha(fechaHastaTop)}`,
        14,
        y,
      );
      y += 6;

      if (productos.length === 0) {
        doc.setFontSize(11);
        doc.text("Sin ventas en el período seleccionado.", 14, y + 6);
      } else {
        const fmtCjUn = (cajas: number, unidades: number) =>
          `${formatMiles(cajas)} cj / ${formatMiles(unidades)} un`;

        const rows = productos.map((p, idx) => {
          const vendido = dividirEnCajasYUnidades(
            p.CantidadVendidaTotalUnidades,
            p.ProductoCantidadCaja,
          );
          const ganancia = p.MontoVendido - p.CostoVendido;
          return [
            String(idx + 1),
            String(p.ProductoCodigo ?? ""),
            String(p.ProductoNombre ?? ""),
            fmtCjUn(vendido.cajas, vendido.unidades),
            formatMiles(p.ProductoPrecioVenta),
            formatMiles(p.ProductoPrecioPromedio),
            formatMiles(ganancia),
            fmtCjUn(p.ProductoStock, p.ProductoStockUnitario),
          ];
        });

        autoTable(doc, {
          head: [
            [
              "#",
              "Código",
              "Producto",
              "Cant. vendida (cj/un)",
              "Precio venta",
              "Precio costo",
              "Ganancia",
              "Stock actual (cj/un)",
            ],
          ],
          body: rows,
          startY: y + 2,
          theme: "grid",
          headStyles: { fillColor: [29, 78, 216], fontSize: 9 },
          styles: { fontSize: 8 },
          margin: { left: 14, right: 14 },
          columnStyles: {
            0: { cellWidth: 10, halign: "right" },
            1: { cellWidth: 32 },
            2: { cellWidth: "auto" },
            3: { cellWidth: 34, halign: "right" },
            4: { cellWidth: 26, halign: "right" },
            5: { cellWidth: 26, halign: "right" },
            6: { cellWidth: 28, halign: "right" },
            7: { cellWidth: 34, halign: "right" },
          },
        });

        y =
          (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
            .finalY + 10;

        const totales = productos.reduce(
          (acc, p) => {
            acc.totalUnidades += p.CantidadVendidaTotalUnidades;
            acc.montoVendido += p.MontoVendido;
            acc.costoVendido += p.CostoVendido;
            return acc;
          },
          { totalUnidades: 0, montoVendido: 0, costoVendido: 0 },
        );
        const gananciaTotal = totales.montoVendido - totales.costoVendido;

        const pageHeight = doc.internal.pageSize.getHeight();
        if (y > pageHeight - 40) {
          doc.addPage();
          y = 18;
        }

        doc.setFontSize(13);
        doc.text("RESUMEN", 14, y);
        y += 7;
        doc.setFontSize(10);
        doc.text(`Productos vendidos: ${productos.length}`, 14, y);
        y += 6;
        doc.text(
          `Total unidades vendidas: ${formatMiles(totales.totalUnidades)} un`,
          14,
          y,
        );
        y += 6;
        doc.text(
          `Monto total ventas: Gs. ${formatMiles(totales.montoVendido)}`,
          14,
          y,
        );
        y += 6;
        doc.text(
          `Costo total ventas: Gs. ${formatMiles(totales.costoVendido)}`,
          14,
          y,
        );
        y += 6;
        doc.setFontSize(11);
        doc.text(
          `Ganancia total: Gs. ${formatMiles(gananciaTotal)}`,
          14,
          y,
        );
      }

      const nombreArchivo = `reporte_mas_vendidos_${fechaDesdeTop}_${fechaHastaTop}.pdf`;
      doc.save(nombreArchivo);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      const e = err as { message?: string };
      setError(
        e?.message || "Error al generar el reporte de productos más vendidos",
      );
    } finally {
      setLoading(false);
    }
  };

  const generarReporteCierre = async () => {
    if (!fechaDesdeCierre || !fechaHastaCierre) {
      setError("Seleccione fecha desde y hasta");
      return;
    }
    if (new Date(fechaDesdeCierre) > new Date(fechaHastaCierre)) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    setResumenesCierre([]);
    setPaginaCierre(1);
    setCierreAbierto(null);
    try {
      const { data, horaCorte = 0 } = await getRegistrosDiariosCajaPorRango(
        fechaDesdeCierre,
        fechaHastaCierre,
      );
      const lista = Array.isArray(data) ? data : [];
      const res = buildResumenesCierre(
        lista,
        fechaDesdeCierre,
        fechaHastaCierre,
        horaCorte,
      );
      setHoraCorteCierre(horaCorte);
      setResumenesCierre(res);
    } catch (e) {
      setError(
        (e as { message?: string })?.message ??
          "Error al cargar registros por rango de fechas",
      );
    } finally {
      setLoading(false);
    }
  };

  // ===== Reportes de Gimnasio =====

  const handleGenerarReporteProximasVencer = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getSuscripcionesProximasAVencer(diasProximas);
      const suscripciones: SuscripcionProximaVencer[] = res.data || res || [];
      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF();
      doc.setFontSize(16);
      doc.text(`Suscripciones próximas a vencer (${diasProximas} días)`, 14, 18);
      doc.setFontSize(10);
      doc.text(
        `Generado: ${formatDateLocal(todayLocalISO())} — ${suscripciones.length} suscripcion(es)`,
        14,
        25,
      );

      const hoy = new Date();
      hoy.setHours(0, 0, 0, 0);
      // SuscripcionFechaFin viene del backend como ISO completo
      // (ej. "2026-05-13T03:00:00.000Z") o como "YYYY-MM-DD" según el driver.
      // Normalizo a fecha local sin horas para que el diff de días sea entero.
      const parseFechaFin = (s: string): Date => {
        if (!s) return new Date(NaN);
        // Si parece "YYYY-MM-DD" (sin T), interpreto como local
        const soloFecha = /^\d{4}-\d{2}-\d{2}$/.test(s);
        const d = soloFecha ? new Date(s + "T00:00:00") : new Date(s);
        d.setHours(0, 0, 0, 0);
        return d;
      };
      const rows = suscripciones.map((s) => {
        const fin = parseFechaFin(s.SuscripcionFechaFin);
        const diasRestantes = Math.round(
          (fin.getTime() - hoy.getTime()) / (1000 * 60 * 60 * 24),
        );
        const estado = Number.isFinite(diasRestantes)
          ? diasRestantes < 0
            ? `Vencida hace ${-diasRestantes}d`
            : diasRestantes === 0
              ? "Vence hoy"
              : `${diasRestantes} días`
          : "-";
        return [
          `${s.ClienteNombre} ${s.ClienteApellido}`.trim(),
          s.PlanNombre,
          formatDateDDMMYYYY(s.SuscripcionFechaFin),
          estado,
          s.EstadoPago,
          formatMiles(s.PlanPrecio),
        ];
      });

      autoTable(doc, {
        head: [["Cliente", "Plan", "Vence", "Estado", "Pago", "Precio"]],
        body: rows,
        startY: 32,
        theme: "grid",
        headStyles: { fillColor: [220, 38, 38], fontSize: 9 },
        styles: { fontSize: 9 },
        margin: { left: 14, right: 14 },
      });

      let y =
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY + 10;
      const pendientes = suscripciones.filter((s) => s.EstadoPago === "PENDIENTE").length;
      const vencidas = rows.filter((r) => String(r[3]).startsWith("Vencida")).length;
      doc.setFontSize(11);
      doc.text("RESUMEN", 14, y);
      y += 6;
      doc.setFontSize(10);
      doc.text(`Total: ${suscripciones.length}  |  Vencidas: ${vencidas}  |  Pago pendiente: ${pendientes}`, 14, y);

      doc.save(`suscripciones_proximas_vencer_${diasProximas}d.pdf`);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setReporteActivo(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || "Error al generar reporte de próximas a vencer");
    } finally {
      setLoading(false);
    }
  };

  // Abre el PDF en una pestaña nueva y además lo descarga, como el resto de
  // los reportes de esta pantalla.
  const entregarPDF = (
    doc: { save: (n: string) => void; output: (t: "blob") => Blob },
    nombre: string,
  ) => {
    doc.save(nombre);
    const url = URL.createObjectURL(doc.output("blob"));
    window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const handleGenerarReporteSociosRecuperar = async () => {
    if (diasDesdeRecuperar > diasHastaRecuperar) {
      setError("El mínimo de días no puede ser mayor que el máximo");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await getSociosRecuperar(diasDesdeRecuperar, diasHastaRecuperar);
      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF();
      doc.setFontSize(16);
      doc.text("Socios para recuperar", 14, 18);
      doc.setFontSize(10);
      doc.text(
        `Vencidos hace ${r.diasDesde} a ${r.diasHasta} días, sin plan vigente ni renovado — Generado: ${formatearFecha(r.fecha)}`,
        14,
        25,
      );

      autoTable(doc, {
        head: [
          [
            "#",
            "Cliente",
            "Teléfono",
            "Último plan",
            "Venció",
            "Días sin plan",
            "Suscr.",
            "Total pagado",
            "Contactado",
          ],
        ],
        body: r.data.map((f, i) => [
          String(i + 1),
          `${f.nombre} ${f.apellido}`.trim(),
          f.telefono || "-",
          f.planNombre,
          formatearFecha(f.fechaVencimiento),
          String(f.diasSinPlan),
          String(f.suscripciones),
          formatMiles(f.totalPagado),
          f.contacto
            ? `${formatearFecha(f.contacto.fecha.slice(0, 10)).slice(0, 5)} ${f.contacto.usuarioNombre}${f.contacto.veces > 1 ? ` (${f.contacto.veces})` : ""}`
            : "-",
        ]),
        startY: 32,
        theme: "grid",
        headStyles: { fillColor: [217, 119, 6], fontSize: 8 },
        styles: { fontSize: 8 },
        margin: { left: 10, right: 10 },
        columnStyles: {
          0: { cellWidth: 8, halign: "right" },
          5: { halign: "right" },
          6: { halign: "right" },
          7: { halign: "right" },
        },
      });

      let y =
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY + 10;
      doc.setFontSize(11);
      doc.text("RESUMEN", 14, y);
      y += 6;
      doc.setFontSize(10);
      doc.text(
        `Total: ${r.resumen.total}  |  Con teléfono: ${r.resumen.conTelefono} (${r.resumen.conWhatsapp} con celular para WhatsApp)  |  Sin teléfono: ${r.resumen.total - r.resumen.conTelefono}  |  Ya contactados: ${r.resumen.conContacto}`,
        14,
        y,
      );
      if (r.resumen.porPlan.length > 0) {
        y += 6;
        doc.text(
          `Por último plan: ${r.resumen.porPlan.map((p) => `${p.planNombre} ${p.cantidad}`).join("  |  ")}`,
          14,
          y,
          { maxWidth: 182 },
        );
      }
      y += 8;
      doc.setFontSize(8);
      doc.text(
        "Suscr. = cantidad de suscripciones que tuvo. Quien ya renovaba varias veces suele ser más fácil de recuperar.",
        14,
        y,
        { maxWidth: 182 },
      );

      entregarPDF(
        doc,
        `socios_para_recuperar_${r.diasDesde}-${r.diasHasta}d_${r.fecha}.pdf`,
      );
      setReporteActivo(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || "Error al generar socios para recuperar");
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarReporteIngresosPlan = async () => {
    if (!fechaDesdePlan || !fechaHastaPlan) {
      setError("Debes seleccionar ambas fechas");
      return;
    }
    if (fechaDesdePlan > fechaHastaPlan) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await getIngresosPorPlan(fechaDesdePlan, fechaHastaPlan);
      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF();
      doc.setFontSize(16);
      doc.text("Ingresos por plan", 14, 18);
      doc.setFontSize(10);
      doc.text(
        `Período: ${formatearFecha(r.fechaDesde)} al ${formatearFecha(r.fechaHasta)} — cobrado en el período`,
        14,
        25,
      );

      const t = r.totales;
      autoTable(doc, {
        head: [
          [
            "Plan",
            "Precio lista",
            "Ingreso",
            "% del total",
            "Suscr.",
            "Personas",
            "Prom./persona",
            "Vigentes",
          ],
        ],
        body: r.planes.map((p) => [
          p.planActivo ? p.planNombre : `${p.planNombre} (inactivo)`,
          formatMiles(p.planPrecio),
          formatMiles(p.ingreso),
          `${p.participacionPct.toFixed(1)}%`,
          String(p.suscripciones),
          String(p.personas),
          p.promedioPorPersona === null ? "-" : formatMiles(p.promedioPorPersona),
          String(p.vigentes),
        ]),
        // columnStyles no se aplica al pie: la alineación va por celda.
        foot: [
          [
            "TOTAL",
            "",
            formatMiles(t.ingreso),
            t.ingreso > 0 ? "100%" : "-",
            String(t.suscripciones),
            String(t.personas),
            t.promedioPorPersona === null ? "-" : formatMiles(t.promedioPorPersona),
            String(t.vigentes),
          ].map((content, i) => ({
            content,
            styles: { halign: i === 0 ? ("left" as const) : ("right" as const) },
          })),
        ],
        startY: 32,
        theme: "grid",
        headStyles: { fillColor: [5, 150, 105], fontSize: 8 },
        footStyles: { fillColor: [226, 232, 240], textColor: 20, fontSize: 8 },
        styles: { fontSize: 8 },
        margin: { left: 10, right: 10 },
        columnStyles: {
          1: { halign: "right" },
          2: { halign: "right" },
          3: { halign: "right" },
          4: { halign: "right" },
          5: { halign: "right" },
          6: { halign: "right" },
          7: { halign: "right" },
        },
      });

      let y =
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY + 10;
      doc.setFontSize(11);
      if (r.planesSinVentas.length > 0) {
        doc.text("PLANES ACTIVOS SIN VENTAS EN EL PERÍODO", 14, y);
        y += 6;
        doc.setFontSize(10);
        doc.text(r.planesSinVentas.join(", "), 14, y, { maxWidth: 182 });
        y += 8;
      }
      doc.setFontSize(8);
      doc.text(
        [
          "Ingreso: pagos cobrados en el período (cierra con la línea Gimnasio del Tablero mensual).",
          "Personas: clientes distintos que pagaron ese plan; el total no repite a quien pagó dos planes.",
          `Vigentes: clientes con ese plan cubriendo el ${formatearFecha(r.fechaHasta)}.`,
        ],
        14,
        y,
      );

      entregarPDF(doc, `ingresos_por_plan_${r.fechaDesde}_${r.fechaHasta}.pdf`);
      setReporteActivo(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || "Error al generar ingresos por plan");
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarReporteControlCaja = async () => {
    if (!fechaDesdeControl || !fechaHastaControl) {
      setError("Debes seleccionar ambas fechas");
      return;
    }
    if (fechaDesdeControl > fechaHastaControl) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await getControlCajaUsuarios(fechaDesdeControl, fechaHastaControl);
      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF({ orientation: "landscape" });
      const finalY = () =>
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY;
      const gs = (n: number | null) => (n === null ? "-" : formatMiles(n));
      const derecha = { halign: "right" as const };

      doc.setFontSize(16);
      doc.text("Control de caja por usuario", 14, 16);
      doc.setFontSize(10);
      doc.text(
        `Período: ${formatearFecha(r.fechaDesde)} al ${formatearFecha(r.fechaHasta)} — por día de trabajo`,
        14,
        23,
      );
      const t = r.totales;
      doc.text(
        `Cobrado: Gs. ${formatMiles(t.cobrado)}  |  Turnos: ${t.turnos}  |  Faltantes: Gs. ${formatMiles(t.faltantes)}  |  Sobrantes: Gs. ${formatMiles(t.sobrantes)}  |  Anulaciones: ${t.anulaciones}  |  Cancelaciones: ${t.cancelaciones}  |  Correcciones: ${t.correcciones}`,
        14,
        29,
      );

      // 1) Resumen por usuario
      autoTable(doc, {
        head: [
          [
            "Usuario",
            "Efectivo",
            "POS",
            "Transf.",
            "Otros",
            "Cancha",
            "Total cobrado",
            "Gastos",
            "Turnos",
            "Faltantes",
            "Sobrantes",
            "Anulaciones",
            "Cancel.",
            "Correc. hechas",
            "Correc. de otros",
          ],
        ],
        body: r.usuarios.map((u) => [
          u.nombre,
          formatMiles(u.cobros.efectivo),
          formatMiles(u.cobros.pos),
          formatMiles(u.cobros.transferencia),
          formatMiles(u.cobros.voucher + u.cobros.credito + u.cobros.otros),
          formatMiles(u.cobros.cancha),
          formatMiles(u.cobros.total),
          formatMiles(u.gastos.monto),
          u.turnos.conDiferencia > 0
            ? `${u.turnos.cantidad} (${u.turnos.conDiferencia} c/dif.)`
            : String(u.turnos.cantidad),
          formatMiles(u.turnos.faltantes),
          formatMiles(u.turnos.sobrantes),
          u.anulaciones.cantidad > 0
            ? `${u.anulaciones.cantidad} (${formatMiles(u.anulaciones.monto)})`
            : "0",
          String(u.cancelaciones.cantidad),
          String(u.correccionesHechas),
          String(u.correccionesDeOtros),
        ]),
        startY: 34,
        theme: "grid",
        headStyles: { fillColor: [30, 64, 175], fontSize: 7.5 },
        styles: { fontSize: 7.5 },
        margin: { left: 10, right: 10 },
        columnStyles: Object.fromEntries(
          Array.from({ length: 14 }, (_, i) => [i + 1, derecha]),
        ),
      });

      // 2) Turnos con diferencia
      let y = finalY() + 9;
      doc.setFontSize(11);
      doc.text("TURNOS CON FALTANTE O SOBRANTE", 14, y);
      if (r.turnosConDiferencia.length === 0) {
        doc.setFontSize(9);
        doc.text("Ningún turno cerró con diferencia en el período.", 14, y + 6);
        y += 12;
      } else {
        autoTable(doc, {
          // "Al cerrar" es lo que pasó esa noche; "Hoy" incluye las
          // correcciones posteriores y el declarado corregido.
          head: [["Cierre", "Usuario", "Caja", "Declarado", "Al cerrar", "Hoy", "Correc. después"]],
          body: r.turnosConDiferencia.map((x) => {
            const dif = (d: number) =>
              d === 0 ? "Cuadra" : d > 0 ? `Faltó ${formatMiles(d)}` : `Sobró ${formatMiles(-d)}`;
            const dc = x.declaradoCorregido;
            return [
              formatearFechaHora(x.cierreFecha),
              x.usuarioNombre,
              x.caja,
              dc
                ? `${formatMiles(dc.antes)} -> ${formatMiles(dc.despues)}\n${dc.motivo}`
                : formatMiles(x.declarado),
              dif(x.diferencia),
              x.diferenciaActual == null ? "-" : dif(x.diferenciaActual),
              String(x.correccionesPosteriores),
            ];
          }),
          startY: y + 3,
          theme: "grid",
          headStyles: { fillColor: [180, 83, 9], fontSize: 8 },
          styles: { fontSize: 8 },
          margin: { left: 10, right: 10 },
          columnStyles: { 3: derecha, 4: derecha, 5: derecha, 6: derecha },
        });
        y = finalY() + 9;
      }

      // 3) Anulaciones y correcciones
      if (y > 180) {
        doc.addPage();
        y = 16;
      }
      doc.setFontSize(11);
      doc.text("ANULACIONES, CANCELACIONES Y CORRECCIONES", 14, y);
      if (r.detalle.length === 0) {
        doc.setFontSize(9);
        doc.text("No hubo anulaciones, cancelaciones ni correcciones en el período.", 14, y + 6);
        y += 12;
      } else {
        autoTable(doc, {
          head: [["Fecha", "Qué", "Hecho por", "Turno de", "Motivo / detalle", "Monto"]],
          body: r.detalle.map((d) => [
            formatearFechaHora(d.fecha),
            d.tipo,
            d.hechoPorNombre,
            d.turnoDeNombre ?? "-",
            d.motivo,
            gs(d.monto),
          ]),
          startY: y + 3,
          theme: "grid",
          headStyles: { fillColor: [100, 116, 139], fontSize: 8 },
          styles: { fontSize: 8 },
          margin: { left: 10, right: 10 },
          columnStyles: { 5: derecha },
        });
        y = finalY() + 8;
      }

      if (y > 185) {
        doc.addPage();
        y = 16;
      }
      doc.setFontSize(7.5);
      doc.text(
        [
          "Cobrado: ingresos de caja registrados por cada usuario (gimnasio, cantina, cancha y cobros de crédito). Cancha guarda todos los medios juntos. Otros = voucher y crédito.",
          "Faltante/sobrante: diferencia de cada turno al cerrar, la misma del ticket de cierre. Correc. de otros: correcciones que otra persona hizo sobre los turnos de ese usuario.",
          "Anulaciones: ventas y pagos anulados, y cobros de cancha anulados, por quien anuló.",
          "Cancel.: suscripciones y reservas canceladas o eliminadas, por quien lo hizo (desde el 02/12/2026; antes no se guardaba). Las reactivaciones van en el detalle.",
        ],
        14,
        y,
      );

      entregarPDF(
        doc,
        `control_caja_usuarios_${r.fechaDesde}_${r.fechaHasta}.pdf`,
      );
      setReporteActivo(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || "Error al generar el control de caja");
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarReporteCobranza = async () => {
    if (!fechaDesdeCobranza || !fechaHastaCobranza) {
      setError("Debes seleccionar ambas fechas");
      return;
    }
    if (new Date(fechaDesdeCobranza) > new Date(fechaHastaCobranza)) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await getReporteCobranza(
        fechaDesdeCobranza,
        fechaHastaCobranza,
        agruparCobranzaPor,
      );
      // El endpoint /pagos/reporte responde { data: { filas, totales }, agruparPor, ... }
      const payload = res?.data ?? res ?? {};
      const filas: CobranzaPeriodoRow[] = payload.filas || [];
      const horaCorteCobranza: number = Number(res?.horaCorte) || 0;
      const totales = payload.totales || {
        contado: 0,
        pos: 0,
        transferencia: 0,
        total: 0,
        cantidad: 0,
      };

      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF();
      doc.setFontSize(16);
      doc.text(`Cobranza de suscripciones por ${agruparCobranzaPor}`, 14, 18);
      doc.setFontSize(10);
      doc.text(
        `Período: ${formatearFecha(fechaDesdeCobranza)} al ${formatearFecha(fechaHastaCobranza)}  ${leyendaDiaOperativo(horaCorteCobranza)}`,
        14,
        25,
      );

      // Cuando se agrupa por día, el backend devuelve un Date (DATE(...)) que
      // viaja como ISO completo. Para semana/mes ya viene formateado por SQL.
      const fmtPeriodo = (p: string): string => {
        if (agruparCobranzaPor !== "dia") return p;
        if (!p) return "-";
        return /^\d{4}-\d{2}-\d{2}$/.test(p)
          ? formatDateDDMMYYYY(p)
          : formatDateDDMMYYYY(new Date(p));
      };
      const rows = filas.map((f) => [
        fmtPeriodo(f.periodo),
        String(f.cantidad),
        formatMiles(f.contado),
        formatMiles(f.pos),
        formatMiles(f.transferencia),
        formatMiles(f.total),
      ]);

      autoTable(doc, {
        head: [["Período", "Pagos", "Contado", "POS", "Transfer", "Total"]],
        body: rows,
        startY: 32,
        theme: "grid",
        headStyles: { fillColor: [16, 185, 129], fontSize: 9 },
        styles: { fontSize: 9 },
        margin: { left: 14, right: 14 },
        columnStyles: {
          1: { halign: "right" },
          2: { halign: "right" },
          3: { halign: "right" },
          4: { halign: "right" },
          5: { halign: "right" },
        },
      });

      let y =
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY + 10;
      doc.setFontSize(11);
      doc.text("TOTALES DEL PERÍODO", 14, y);
      y += 6;
      doc.setFontSize(10);
      doc.text(
        `Pagos: ${totales.cantidad}  |  Contado: ${formatMiles(totales.contado)}  |  POS: ${formatMiles(totales.pos)}  |  Transfer: ${formatMiles(totales.transferencia)}`,
        14,
        y,
      );
      y += 6;
      doc.setFontSize(12);
      doc.setFont("helvetica", "bold");
      doc.text(`Total: Gs. ${formatMiles(totales.total)}`, 14, y);
      doc.setFont("helvetica", "normal");

      doc.save(`cobranza_${agruparCobranzaPor}_${fechaDesdeCobranza}_${fechaHastaCobranza}.pdf`);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setReporteActivo(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || "Error al generar reporte de cobranza");
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarReporteRanking = async () => {
    if (!fechaDesdeRank || !fechaHastaRank) {
      setError("Debes seleccionar ambas fechas");
      return;
    }
    if (new Date(fechaDesdeRank) > new Date(fechaHastaRank)) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data: RankingAsistenciaRow[] = await getRankingAsistencia(
        fechaDesdeRank,
        fechaHastaRank,
        limitRank,
      );

      // Días totales del período (para calcular % de asistencia)
      const desde = new Date(fechaDesdeRank + "T00:00:00");
      const hasta = new Date(fechaHastaRank + "T00:00:00");
      const diasPeriodo = Math.max(
        1,
        Math.floor((hasta.getTime() - desde.getTime()) / (1000 * 60 * 60 * 24)) + 1,
      );

      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF();
      doc.setFontSize(16);
      doc.text(`Ranking de asistencia (Top ${limitRank})`, 14, 18);
      doc.setFontSize(10);
      doc.text(
        `Período: ${formatearFecha(fechaDesdeRank)} al ${formatearFecha(fechaHastaRank)} (${diasPeriodo} días)`,
        14,
        25,
      );

      const rows = data.map((r, i) => {
        const pct = ((r.diasDistintos / diasPeriodo) * 100).toFixed(0);
        return [
          String(i + 1),
          `${r.ClienteNombre} ${r.ClienteApellido}`.trim(),
          r.ClienteTelefono || "-",
          String(r.cantidad),
          String(r.diasDistintos),
          `${pct}%`,
          formatDateDDMMYYYY(r.ultimaFecha),
        ];
      });

      autoTable(doc, {
        head: [
          [
            "#",
            "Cliente",
            "Teléfono",
            "Total",
            "Días",
            "% Asist.",
            "Última",
          ],
        ],
        body: rows,
        startY: 32,
        theme: "grid",
        headStyles: { fillColor: [99, 102, 241], fontSize: 9 },
        styles: { fontSize: 9 },
        margin: { left: 14, right: 14 },
        columnStyles: {
          0: { cellWidth: 10, halign: "right" },
          1: { cellWidth: "auto" },
          2: { cellWidth: 30 },
          3: { cellWidth: 18, halign: "right" },
          4: { cellWidth: 18, halign: "right" },
          5: { cellWidth: 20, halign: "right" },
          6: { cellWidth: 24, halign: "right" },
        },
      });

      const totalAsist = data.reduce((acc, r) => acc + r.cantidad, 0);
      let y =
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY + 10;
      doc.setFontSize(11);
      doc.text("RESUMEN", 14, y);
      y += 6;
      doc.setFontSize(10);
      doc.text(
        `Clientes en ranking: ${data.length}  |  Asistencias totales: ${totalAsist}  |  Promedio por cliente: ${data.length > 0 ? (totalAsist / data.length).toFixed(1) : 0}`,
        14,
        y,
      );

      doc.save(`ranking_asistencia_${fechaDesdeRank}_${fechaHastaRank}.pdf`);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setReporteActivo(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || "Error al generar ranking de asistencia");
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarResumenLocal = async () => {
    if (!fechaDesdeLocal || !fechaHastaLocal) {
      setError("Debes seleccionar ambas fechas");
      return;
    }
    if (fechaDesdeLocal > fechaHastaLocal) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await getResumenLocal(fechaDesdeLocal, fechaHastaLocal);
      // Los turnos apertura→cierre se arman igual que en "Cierre de caja por
      // rango"; cada cierre trae el local de su caja.
      const cierres = buildResumenesCierre(
        data.caja,
        fechaDesdeLocal,
        fechaHastaLocal,
        data.horaCorte ?? 0,
      );
      await generarPDFResumenLocal(data, cierres);
      setReporteActivo(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || "Error al generar el resumen por local");
    } finally {
      setLoading(false);
    }
  };

  const handleGenerarReporteOrigen = async () => {
    if (!fechaDesdeOrigen || !fechaHastaOrigen) {
      setError("Debes seleccionar ambas fechas");
      return;
    }
    if (new Date(fechaDesdeOrigen) > new Date(fechaHastaOrigen)) {
      setError("La fecha desde no puede ser mayor que la fecha hasta");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data, horaCorte = 0 } = await getRegistrosDiariosCajaPorRango(
        fechaDesdeOrigen,
        fechaHastaOrigen,
      );
      // El endpoint trae un día de margen a cada lado: se recorta por día de
      // trabajo (lo de la madrugada cuenta para el día anterior).
      const diaDe = (r: { RegistroDiarioCajaFecha: string }) =>
        diaOperativoStr(r.RegistroDiarioCajaFecha, horaCorte);
      const lista = (Array.isArray(data) ? data : []).filter((r) => {
        const f = diaDe(r);
        return f >= fechaDesdeOrigen && f <= fechaHastaOrigen;
      });

      // Clave ordenable + etiqueta del período (semana = lunes que la inicia).
      // Recibe el día de trabajo (YYYY-MM-DD), no la fecha del registro.
      const periodoDe = (dia: string): { key: string; label: string } => {
        const d = new Date(`${dia}T12:00:00`);
        if (agruparOrigenPor === "mes") {
          const m = String(d.getMonth() + 1).padStart(2, "0");
          return { key: `${d.getFullYear()}-${m}`, label: `${m}/${d.getFullYear()}` };
        }
        if (agruparOrigenPor === "semana") {
          const lunes = new Date(d.getFullYear(), d.getMonth(), d.getDate());
          lunes.setDate(lunes.getDate() - ((lunes.getDay() + 6) % 7));
          return {
            key: toLocalDateStr(lunes.toISOString()),
            label: `Sem. ${formatDateDDMMYYYY(lunes)}`,
          };
        }
        return { key: dia, label: formatDateDDMMYYYY(d) };
      };

      const porPeriodo = new Map<string, { label: string; regs: typeof lista }>();
      for (const r of lista) {
        const { key, label } = periodoDe(diaDe(r));
        const g = porPeriodo.get(key) ?? { label, regs: [] };
        g.regs.push(r);
        porPeriodo.set(key, g);
      }
      const filas = [...porPeriodo.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, g]) => ({ label: g.label, d: desglosarIngresos(g.regs) }))
        .filter((f) => ORIGENES.some((o) => f.d[o.key].total > 0));
      const totales: DesgloseIngresos = filas.reduce(
        (acc, f) => sumarDesgloses(acc, f.d),
        desgloseVacio(),
      );
      // "Otros" (cancha, etc.) sólo se muestra si hubo movimientos.
      const conOtros = totales.otros.total > 0;
      const totalFila = (d: DesgloseIngresos) =>
        d.gimnasio.total + d.productos.total + d.otros.total;

      const { jsPDF, autoTable } = await loadPdf();
      const doc = new jsPDF({ orientation: "landscape", format: "a4" });
      doc.setFontSize(16);
      const etiquetaAgrupar = { dia: "día", semana: "semana", mes: "mes" }[agruparOrigenPor];
      doc.text(`Ingresos por origen (por ${etiquetaAgrupar})`, 14, 16);
      doc.setFontSize(10);
      doc.text(
        `Período: ${formatearFecha(fechaDesdeOrigen)} al ${formatearFecha(fechaHastaOrigen)}  ${leyendaDiaOperativo(horaCorte)}`,
        14,
        23,
      );

      const celdas = (d: DesgloseIngresos) => [
        formatMiles(d.gimnasio.efectivo),
        formatMiles(d.gimnasio.pos),
        formatMiles(d.gimnasio.voucher),
        formatMiles(d.gimnasio.transfer),
        formatMiles(d.gimnasio.total),
        formatMiles(d.productos.efectivo),
        formatMiles(d.productos.pos),
        formatMiles(d.productos.voucher),
        formatMiles(d.productos.transfer),
        formatMiles(d.productos.total),
        ...(conOtros ? [formatMiles(d.otros.total)] : []),
        formatMiles(totalFila(d)),
      ];
      const medios = ["Efectivo", "POS", "Voucher", "Transfer", "Total"];
      const numCols = 1 + 10 + (conOtros ? 1 : 0) + 1;

      autoTable(doc, {
        head: [
          [
            { content: "Período", rowSpan: 2, styles: { halign: "left", valign: "middle" } },
            { content: "GIMNASIO", colSpan: 5, styles: { halign: "center" } },
            { content: "PRODUCTOS", colSpan: 5, styles: { halign: "center" } },
            ...(conOtros ? [{ content: "Otros", rowSpan: 2, styles: { valign: "middle" as const } }] : []),
            { content: "Total", rowSpan: 2, styles: { valign: "middle" } },
          ],
          [...medios, ...medios],
        ],
        body: filas.map((f) => [f.label, ...celdas(f.d)]),
        foot: [[{ content: "TOTAL", styles: { halign: "left" } }, ...celdas(totales)]],
        startY: 30,
        theme: "grid",
        headStyles: { fillColor: [37, 99, 235], fontSize: 8, halign: "right" },
        footStyles: { fillColor: [226, 232, 240], textColor: 20, fontStyle: "bold", halign: "right" },
        styles: { fontSize: 8 },
        margin: { left: 14, right: 14 },
        columnStyles: Object.fromEntries(
          Array.from({ length: numCols - 1 }, (_, i) => [i + 1, { halign: "right" }]),
        ),
      });

      let y =
        (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
          .finalY + 10;
      doc.setFontSize(11);
      doc.text("TOTALES DEL PERÍODO", 14, y);
      y += 6;
      doc.setFontSize(10);
      const resumen = ORIGENES.filter((o) => o.key !== "otros" || conOtros)
        .map((o) => `${o.label}: Gs. ${formatMiles(totales[o.key].total)}`)
        .join("  |  ");
      doc.text(resumen, 14, y);
      y += 7;
      doc.setFontSize(12);
      doc.setFont("helvetica", "bold");
      doc.text(`Total ingresos: Gs. ${formatMiles(totalFila(totales))}`, 14, y);
      doc.setFont("helvetica", "normal");
      if (conOtros) {
        y += 6;
        doc.setFontSize(8);
        doc.text("Otros: cobros de cancha y movimientos que no son suscripciones ni ventas.", 14, y);
      }

      doc.save(`ingresos_origen_${agruparOrigenPor}_${fechaDesdeOrigen}_${fechaHastaOrigen}.pdf`);
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setReporteActivo(null);
    } catch (err) {
      const e = err as { message?: string };
      setError(e?.message || "Error al generar reporte de ingresos por origen");
    } finally {
      setLoading(false);
    }
  };

  const exportarCierrePDF = async () => {
    if (resumenesCierre.length === 0) return;
    const { jsPDF, autoTable } = await loadPdf();
    const doc = new jsPDF({ orientation: "landscape", format: "a4" });
    doc.setFontSize(14);
    doc.text(
      `Reporte de cierre de caja - ${formatDateDDMMYYYY(fechaDesdeCierre)} a ${formatDateDDMMYYYY(fechaHastaCierre)}`,
      14,
      14,
    );
    if (horaCorteCierre) {
      doc.setFontSize(9);
      doc.text(
        `${leyendaDiaOperativo(horaCorteCierre)} Cada turno cuenta para el día de trabajo en que cerró.`,
        14,
        19,
      );
    }
    const rows = resumenesCierre.map((r) => [
      r.fechaCierre,
      r.cajaDescripcion,
      r.usuarioId,
      formatMiles(r.apertura),
      formatMiles(r.cierre),
      formatMiles(r.egresos),
      formatMiles(r.control.porOrigen.gimnasio.total),
      formatMiles(r.control.porOrigen.productos.total),
      ...(hayOtrosCierre ? [formatMiles(r.control.porOrigen.otros.total)] : []),
      formatMiles(r.ingresosPOS),
      formatMiles(r.ingresosVoucher),
      formatMiles(r.ingresosTransfer),
      formatMiles(r.totalIngresos),
      formatMiles(r.diferencia),
      formatMiles(r.control.esperado),
      formatMiles(r.sobranteFaltante),
    ]);
    autoTable(doc, {
      head: [
        [
          "Fecha cierre",
          "Caja",
          "Usuario",
          "Apertura",
          "Cierre",
          "Egresos",
          "Efect.Gim.",
          "Efect.Prod.",
          ...(hayOtrosCierre ? ["Efect.Otros"] : []),
          "POS",
          "Voucher",
          "Transfer",
          "Total ing.",
          "Diferencia",
          "Esperado",
          "S/F",
        ],
      ],
      body: rows,
      startY: 22,
      theme: "grid",
      headStyles: { fillColor: [37, 99, 235], fontSize: 8 },
      styles: { fontSize: 7 },
      margin: { left: 14, right: 14 },
    });
    let y =
      (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
        .finalY + 10;
    doc.setFontSize(11);
    doc.text("TOTALES", 14, y);
    y += 5;
    doc.setFontSize(8);
    doc.text("Suma de todos los registros del período", 14, y);
    y += 6;
    doc.setFontSize(10);
    doc.text(
      `Total registros: ${resumenesCierre.length} | Total ingresos: ${formatMiles(
        totalesGeneralesCierre.totalIngresos,
      )} | Total egresos: ${formatMiles(totalesGeneralesCierre.egresos)}`,
      14,
      y,
    );
    y += 6;
    doc.setFontSize(9);
    doc.text(
      `Ing. efectivo: ${formatMiles(
        totalesGeneralesCierre.ingresos,
      )} | POS: ${formatMiles(
        totalesGeneralesCierre.ingresosPOS,
      )} | Voucher: ${formatMiles(
        totalesGeneralesCierre.ingresosVoucher,
      )} | Transfer: ${formatMiles(totalesGeneralesCierre.ingresosTransfer)}`,
      14,
      y,
    );
    y += 6;
    doc.text(
      `Efectivo Gimnasio: ${formatMiles(
        totalesGeneralesCierre.efectivoGimnasio,
      )} | Efectivo Productos: ${formatMiles(totalesGeneralesCierre.efectivoProductos)}${
        hayOtrosCierre
          ? ` | Efectivo Otros: ${formatMiles(totalesGeneralesCierre.efectivoOtros)}`
          : ""
      }`,
      14,
      y,
    );

    // Detalle de efectivo de los cierres con sobrante/faltante, para poder
    // buscar en qué movimiento está la diferencia.
    const conDiferencia = resumenesCierre.filter((r) => r.sobranteFaltante !== 0);
    if (conDiferencia.length > 0) {
      doc.addPage();
      doc.setFontSize(13);
      doc.text("Detalle de efectivo de los cierres con diferencia", 14, 14);
      let yDet = 20;
      for (const r of conDiferencia) {
        const c = r.control;
        const body: (string | { content: string; styles: object })[][] = [
          ["", "Apertura", formatMiles(c.apertura)],
        ];
        const grupo = (titulo: string, g: { total: number; movimientos: { id: number; detalle: string; monto: number }[] }) => {
          body.push([
            { content: "", styles: {} },
            { content: titulo, styles: { fontStyle: "bold" } },
            { content: formatMiles(g.total), styles: { fontStyle: "bold" } },
          ]);
          for (const m of g.movimientos) {
            body.push([`#${m.id}`, `   ${m.detalle}`, formatMiles(m.monto)]);
          }
        };
        for (const o of ORIGENES) {
          if (o.key === "otros" && c.porOrigen.otros.movimientos.length === 0) continue;
          grupo(`+ Efectivo ${o.label}`, c.porOrigen[o.key]);
        }
        grupo("- Egresos", c.egresos);
        const sf = c.diferencia > 0 ? "Faltante" : "Sobrante";
        body.push(
          ["", { content: "Efectivo esperado", styles: { fontStyle: "bold" } }, { content: formatMiles(c.esperado), styles: { fontStyle: "bold" } }],
          ["", "Cierre declarado", formatMiles(c.declarado)],
          [
            "",
            { content: sf, styles: { fontStyle: "bold", textColor: c.diferencia > 0 ? [185, 28, 28] : [180, 83, 9] } },
            { content: formatMiles(Math.abs(c.diferencia)), styles: { fontStyle: "bold", textColor: c.diferencia > 0 ? [185, 28, 28] : [180, 83, 9] } },
          ],
        );
        autoTable(doc, {
          head: [[{ content: `${r.fechaCierre} - ${r.cajaDescripcion} - ${r.usuarioId}`, colSpan: 3 }]],
          body,
          startY: yDet,
          // Cada cierre entero en una página (si no entra, pasa a la siguiente).
          pageBreak: "avoid",
          theme: "plain",
          headStyles: { fillColor: [241, 245, 249], textColor: 20, fontSize: 9 },
          styles: { fontSize: 8, cellPadding: 1 },
          margin: { left: 14 },
          tableWidth: 150,
          columnStyles: {
            0: { cellWidth: 14, textColor: [148, 163, 184] },
            1: { cellWidth: 106 },
            2: { cellWidth: 30, halign: "right" },
          },
        });
        yDet =
          (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable
            .finalY + 8;
      }
    }

    const pdfBlob = doc.output("blob");
    const pdfUrl = URL.createObjectURL(pdfBlob);
    const link = document.createElement("a");
    link.href = pdfUrl;
    link.download = `reporte_cierre_caja_${fechaDesdeCierre}_${fechaHastaCierre}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    const openLink = document.createElement("a");
    openLink.href = pdfUrl;
    openLink.target = "_blank";
    document.body.appendChild(openLink);
    openLink.click();
    document.body.removeChild(openLink);
    setTimeout(() => URL.revokeObjectURL(pdfUrl), 2000);
  };

  // Metadata de las tarjetas (para grid + abrir modal)
  const renderCard = (
    titulo: string,
    descripcion: string,
    icono: string,
    accent: string,
    onClick: () => void,
  ) => (
    <button
      onClick={onClick}
      disabled={loading}
      className={`text-left bg-white p-4 rounded-lg shadow-sm border border-slate-200 hover:${accent} hover:shadow-md transition group disabled:opacity-50 disabled:cursor-not-allowed`}
    >
      <div className="flex items-start gap-3">
        <div className="text-2xl leading-none mt-0.5">{icono}</div>
        <div className="flex-1 min-w-0">
          <h3 className="font-semibold text-slate-900 text-sm leading-snug">
            {titulo}
          </h3>
          <p className="text-xs text-slate-500 mt-1 line-clamp-2">
            {descripcion}
          </p>
        </div>
      </div>
    </button>
  );

  return (
    <div className="container mx-auto px-4 py-6 max-w-7xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900">Reportes</h1>
        <p className="text-sm text-slate-500 mt-1">
          Elegí un reporte para generarlo en PDF.
        </p>
      </div>

      {error && (
        <div className="text-red-700 bg-red-50 border border-red-200 p-3 rounded-md mb-4 text-sm">
          {error}
        </div>
      )}

      <div className="space-y-8">
        {/* === Sección Gimnasio === */}
        <section>
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Gimnasio
            </h2>
            <span className="text-xs text-slate-400">5 reportes</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {renderCard(
              "Socios para recuperar",
              "Socios que vencieron y no renovaron, con teléfono y último plan, para llamarlos.",
              "📞",
              "border-amber-300",
              () => {
                setError(null);
                setListaRecuperar(null);
                setReporteActivo("recuperar");
              },
            )}
            {renderCard(
              "Ingresos por plan",
              "Cuánto cobró cada plan en el período, su % del total, personas y vigentes.",
              "💰",
              "border-emerald-300",
              () => {
                setError(null);
                setReporteActivo("ingresosplan");
              },
            )}
            {renderCard(
              "Suscripciones próximas a vencer",
              "Clientes con suscripción que vence en los próximos N días, con estado de pago.",
              "🔔",
              "border-rose-300",
              () => {
                setError(null);
                setReporteActivo("proximas");
              },
            )}
            {renderCard(
              "Cobranza por período",
              "Totales de pagos agrupados por día/semana/mes, desglosando Contado, POS y Transferencia.",
              "📊",
              "border-emerald-300",
              () => {
                setError(null);
                setReporteActivo("cobranza");
              },
            )}
            {renderCard(
              "Ranking de asistencia",
              "Top de clientes más frecuentes del período con días asistidos y % de asistencia.",
              "🏃",
              "border-indigo-300",
              () => {
                setError(null);
                setReporteActivo("ranking");
              },
            )}
          </div>
        </section>

        {/* === Sección Ventas y Stock === */}
        <section>
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Ventas y stock
            </h2>
            <span className="text-xs text-slate-400">5 reportes</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {renderCard(
              "Stock valorizado",
              "Productos con stock + capital inmovilizado a precio de costo. Desglose por almacén.",
              "📦",
              "border-teal-300",
              () => {
                setError(null);
                handleGenerarReporteStock();
              },
            )}
            {renderCard(
              "Créditos pendientes",
              "Lista de saldos a cobrar por cliente con totales por venta.",
              "💳",
              "border-green-300",
              () => {
                setError(null);
                handleGenerarPDF();
              },
            )}
            {renderCard(
              "Ventas por cliente",
              "Detalle de ventas por cliente (o todos), con pagos de crédito y totales por tipo.",
              "🧾",
              "border-blue-300",
              () => {
                setError(null);
                setReporteActivo("ventas");
              },
            )}
            {renderCard(
              "Productos vendidos y comprados",
              "Por período: cantidades, monto facturado, costo, ganancia y margen %.",
              "🔁",
              "border-blue-300",
              () => {
                setError(null);
                setReporteActivo("movimientos");
              },
            )}
            {renderCard(
              "Productos más vendidos",
              "Ranking de productos por cantidad vendida con precio venta, costo y stock actual.",
              "🏆",
              "border-indigo-300",
              () => {
                setError(null);
                setReporteActivo("masvendidos");
              },
            )}
          </div>
        </section>

        {/* === Sección Caja === */}
        <section>
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Caja
            </h2>
            <span className="text-xs text-slate-400">4 reportes</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-3">
            {renderCard(
              "Control de caja por usuario",
              "Por cajero: cobrado por medio, faltantes y sobrantes, anulaciones, cancelaciones de suscripciones y reservas, y correcciones de caja.",
              "🕵️",
              "border-indigo-300",
              () => {
                setError(null);
                setReporteActivo("controlcaja");
              },
            )}
            {renderCard(
              "Resumen por local",
              "Gimnasio y Salón por separado y total general: suscripciones, ventas, caja, faltantes, créditos y stock.",
              "🏢",
              "border-blue-300",
              () => {
                setError(null);
                setReporteActivo("local");
              },
            )}
            {renderCard(
              "Ingresos por origen",
              "Ingresos de Gimnasio (suscripciones) y de Productos (ventas) por separado, por día/semana/mes y medio de pago.",
              "🧮",
              "border-amber-300",
              () => {
                setError(null);
                setReporteActivo("origen");
              },
            )}
          </div>
          <div className="bg-white p-4 rounded-lg shadow-sm border border-slate-200">
            <div className="flex items-start gap-3 mb-4">
              <div className="text-2xl leading-none">💼</div>
              <div className="flex-1">
                <h3 className="font-semibold text-slate-900 text-sm">
                  Cierre de caja por rango
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Apertura, ingresos por método, egresos y diferencia de cada cierre del período.
                </p>
              </div>
            </div>
          <div className="flex flex-wrap items-end gap-3 mb-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Desde
              </label>
              <input
                type="date"
                value={fechaDesdeCierre}
                onChange={(e) => setFechaDesdeCierre(e.target.value)}
                className="px-3 py-1.5 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                disabled={loading}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Hasta
              </label>
              <input
                type="date"
                value={fechaHastaCierre}
                onChange={(e) => setFechaHastaCierre(e.target.value)}
                className="px-3 py-1.5 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                disabled={loading}
              />
            </div>
            <button
              className="bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold py-1.5 px-4 rounded-md shadow-sm transition disabled:opacity-50"
              onClick={generarReporteCierre}
              disabled={loading}
            >
              {loading ? "Cargando…" : "Generar"}
            </button>
            {resumenesCierre.length > 0 && (
              <button
                className="bg-slate-700 hover:bg-slate-800 text-white text-sm font-semibold py-1.5 px-4 rounded-md shadow-sm transition"
                onClick={exportarCierrePDF}
              >
                Exportar PDF
              </button>
            )}
          </div>

          {resumenesCierre.length > 0 && (
            <>
              <p className="text-xs text-slate-500 mb-2">
                {resumenesCierre.length} cierre(s) en el período. Página{" "}
                {paginaCierre} de {totalPaginasCierre}.
                {horaCorteCierre > 0 &&
                  ` ${leyendaDiaOperativo(horaCorteCierre)}`}
              </p>
              <div className="overflow-x-auto -mx-2 mb-4">
                <table className="w-full border-collapse text-sm min-w-[1100px]">
                  <thead className="sticky top-0 bg-slate-100 z-10">
                    <tr className="border-b border-slate-300">
                      <th className="text-left py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Fecha cierre
                      </th>
                      <th className="text-left py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Caja
                      </th>
                      <th className="text-left py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Usuario
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Apertura
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Cierre
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Egresos
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Efect. Gimnasio
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Efect. Productos
                      </th>
                      {hayOtrosCierre && (
                        <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                          Efect. Otros
                        </th>
                      )}
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        POS
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Voucher
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Transfer
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Total ing.
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Diferencia
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Efect. esperado
                      </th>
                      <th className="text-right py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        Sobrante/Faltante
                      </th>
                      <th className="py-2 px-2 font-semibold text-slate-800 whitespace-nowrap">
                        <span className="sr-only">Ticket</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {resumenesPaginados.map((r, idx) => {
                      const key = `${r.fechaCierre}-${r.cajaId}-${r.usuarioId}-${idx}`;
                      const abierto = cierreAbierto === key;
                      const colorSF =
                        r.sobranteFaltante > 0
                          ? "text-red-700 font-semibold"
                          : r.sobranteFaltante < 0
                            ? "text-amber-700 font-semibold"
                            : "text-slate-700";
                      return (
                        <React.Fragment key={key}>
                          <tr
                            className={`border-b border-slate-200 cursor-pointer ${abierto ? "bg-blue-50" : "hover:bg-slate-50"}`}
                            onClick={() => setCierreAbierto(abierto ? null : key)}
                            title="Ver los movimientos en efectivo de este cierre"
                          >
                            <td className="py-1.5 px-2 whitespace-nowrap text-slate-700">
                              <span className="inline-block w-3 text-slate-400">{abierto ? "▾" : "▸"}</span>{" "}
                              {r.fechaCierre}
                            </td>
                            <td className="py-1.5 px-2 whitespace-nowrap text-slate-700">
                              {r.cajaDescripcion}
                            </td>
                            <td className="py-1.5 px-2 whitespace-nowrap text-slate-700">
                              {r.usuarioId}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.apertura)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.cierre)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.egresos)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.control.porOrigen.gimnasio.total)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.control.porOrigen.productos.total)}
                            </td>
                            {hayOtrosCierre && (
                              <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                                {formatMiles(r.control.porOrigen.otros.total)}
                              </td>
                            )}
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.ingresosPOS)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.ingresosVoucher)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.ingresosTransfer)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.totalIngresos)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.diferencia)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-700">
                              {formatMiles(r.control.esperado)}
                            </td>
                            <td className={`py-1.5 px-2 text-right font-mono ${colorSF}`}>
                              {r.sobranteFaltante > 0
                                ? `Falt. ${formatMiles(r.sobranteFaltante)}`
                                : r.sobranteFaltante < 0
                                  ? `Sobr. ${formatMiles(-r.sobranteFaltante)}`
                                  : "0"}
                            </td>
                            <td className="py-1 px-2 text-right">
                              <BotonTicketCierre aperturaId={r.aperturaId} compacto />
                            </td>
                          </tr>
                          {abierto && (
                            <tr className="border-b border-slate-200 bg-slate-50">
                              <td colSpan={hayOtrosCierre ? 17 : 16} className="px-6 py-3">
                                <DetalleEfectivo control={r.control} />
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {totalPaginasCierre > 1 && (
                <div className="flex items-center justify-between mb-4">
                  <button
                    className="px-4 py-2 border border-slate-300 rounded-lg text-sm font-medium disabled:opacity-50"
                    onClick={() => setPaginaCierre((p) => Math.max(1, p - 1))}
                    disabled={paginaCierre <= 1}
                  >
                    Anterior
                  </button>
                  <span className="text-sm text-slate-600">
                    Página {paginaCierre} de {totalPaginasCierre}
                  </span>
                  <button
                    className="px-4 py-2 border border-slate-300 rounded-lg text-sm font-medium disabled:opacity-50"
                    onClick={() =>
                      setPaginaCierre((p) =>
                        Math.min(totalPaginasCierre, p + 1),
                      )
                    }
                    disabled={paginaCierre >= totalPaginasCierre}
                  >
                    Siguiente
                  </button>
                </div>
              )}
              <div className="p-4 bg-slate-50 rounded-lg border border-slate-200">
                <h3 className="font-semibold text-slate-800 mb-1">TOTALES</h3>
                <p className="text-slate-500 text-xs mb-3">
                  Suma de todos los registros del período
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 text-sm">
                  <div>
                    <span className="text-slate-500">Ingresos efectivo:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.ingresos)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Efect. Gimnasio:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.efectivoGimnasio)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Efect. Productos:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.efectivoProductos)}
                    </span>
                  </div>
                  {hayOtrosCierre && (
                    <div>
                      <span className="text-slate-500">Efect. Otros:</span>{" "}
                      <span className="font-mono font-medium">
                        {formatMiles(totalesGeneralesCierre.efectivoOtros)}
                      </span>
                    </div>
                  )}
                  <div>
                    <span className="text-slate-500">POS:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.ingresosPOS)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Voucher:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.ingresosVoucher)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Transfer:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.ingresosTransfer)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Total ingresos:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.totalIngresos)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Total egresos:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.egresos)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Diferencia:</span>{" "}
                    <span className="font-mono font-medium">
                      {formatMiles(totalesGeneralesCierre.diferencia)}
                    </span>
                  </div>
                </div>
              </div>
            </>
          )}
          </div>
        </section>
      </div>

      {/* Loading overlay durante generación */}
      {loading && (
        <div className="fixed top-4 right-4 bg-slate-900 text-white text-sm font-medium px-4 py-2 rounded-md shadow-lg z-50">
          Generando reporte…
        </div>
      )}

      {/* Modal de configuración de reportes */}
      {reporteActivo && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-40 p-4"
          onClick={() => !loading && setReporteActivo(null)}
        >
          <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="reporte-modal-title"
            className={`bg-white rounded-lg shadow-xl w-full p-6 ${
              reporteActivo === "recuperar" && listaRecuperar
                ? "max-w-2xl"
                : "max-w-lg"
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-start mb-4">
              <h3
                id="reporte-modal-title"
                className="text-lg font-semibold text-slate-900"
              >
                {reporteActivo === "recuperar" && "Socios para recuperar"}
                {reporteActivo === "ingresosplan" && "Ingresos por plan"}
                {reporteActivo === "proximas" && "Suscripciones próximas a vencer"}
                {reporteActivo === "cobranza" && "Cobranza por período"}
                {reporteActivo === "ranking" && "Ranking de asistencia"}
                {reporteActivo === "ventas" && "Ventas por cliente"}
                {reporteActivo === "movimientos" && "Productos vendidos y comprados"}
                {reporteActivo === "masvendidos" && "Productos más vendidos"}
                {reporteActivo === "origen" && "Ingresos por origen"}
                {reporteActivo === "local" && "Resumen por local"}
                {reporteActivo === "controlcaja" && "Control de caja por usuario"}
              </h3>
              <button
                onClick={() => setReporteActivo(null)}
                className="text-slate-400 hover:text-slate-700 text-2xl leading-none p-0 w-8 h-8 flex items-center justify-center rounded hover:bg-slate-100"
                aria-label="Cerrar"
              >
                ×
              </button>
            </div>

            {reporteActivo === "recuperar" && (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Vencidos hace
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      max={365}
                      value={diasDesdeRecuperar}
                      onChange={(e) => {
                        setListaRecuperar(null);
                        setDiasDesdeRecuperar(
                          Math.min(365, Math.max(0, parseInt(e.target.value, 10) || 0)),
                        );
                      }}
                      aria-label="Mínimo de días vencido"
                      className="w-20 px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                    <span className="text-sm text-slate-600">a</span>
                    <input
                      type="number"
                      min={0}
                      max={365}
                      value={diasHastaRecuperar}
                      onChange={(e) => {
                        setListaRecuperar(null);
                        setDiasHastaRecuperar(
                          Math.min(365, Math.max(0, parseInt(e.target.value, 10) || 0)),
                        );
                      }}
                      aria-label="Máximo de días vencido"
                      className="w-20 px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                    <span className="text-sm text-slate-600">días</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Solo quienes no tienen otro plan vigente ni renovado. Los más
                    recientes primero.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    onClick={() => {
                      if (diasDesdeRecuperar > diasHastaRecuperar) {
                        setError("El mínimo de días no puede ser mayor que el máximo");
                        return;
                      }
                      setError(null);
                      setListaRecuperar({
                        desde: diasDesdeRecuperar,
                        hasta: diasHastaRecuperar,
                      });
                    }}
                    disabled={loading}
                    className="w-full border border-amber-600 text-amber-700 hover:bg-amber-50 font-semibold py-2 rounded-md transition disabled:opacity-50"
                  >
                    Ver lista para contactar
                  </button>
                  <button
                    onClick={handleGenerarReporteSociosRecuperar}
                    disabled={loading}
                    className="w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                  >
                    {loading ? "Generando…" : "Generar PDF"}
                  </button>
                </div>
                {listaRecuperar && (
                  <ListaRecuperar
                    diasDesde={listaRecuperar.desde}
                    diasHasta={listaRecuperar.hasta}
                  />
                )}
              </div>
            )}

            {reporteActivo === "ingresosplan" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesdePlan}
                      onChange={(e) => setFechaDesdePlan(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHastaPlan}
                      onChange={(e) => setFechaHastaPlan(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <button
                  onClick={handleGenerarReporteIngresosPlan}
                  disabled={loading}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "proximas" && (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Vence en los próximos
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={diasProximas}
                      onChange={(e) => setDiasProximas(Math.max(1, parseInt(e.target.value, 10) || 1))}
                      className="w-24 px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                    <span className="text-sm text-slate-600">días</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    También incluye las vencidas en los últimos 7 días.
                  </p>
                </div>
                <button
                  onClick={handleGenerarReporteProximasVencer}
                  disabled={loading}
                  className="w-full bg-rose-600 hover:bg-rose-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "cobranza" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesdeCobranza}
                      onChange={(e) => setFechaDesdeCobranza(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHastaCobranza}
                      onChange={(e) => setFechaHastaCobranza(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Agrupar por
                  </label>
                  <div className="flex gap-2">
                    {(["dia", "semana", "mes"] as const).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setAgruparCobranzaPor(opt)}
                        className={`flex-1 px-3 py-1.5 rounded-md text-sm font-medium border transition ${
                          agruparCobranzaPor === opt
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                        }`}
                      >
                        {opt === "dia" ? "Día" : opt === "semana" ? "Semana" : "Mes"}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  onClick={handleGenerarReporteCobranza}
                  disabled={loading}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "controlcaja" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesdeControl}
                      onChange={(e) => setFechaDesdeControl(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHastaControl}
                      onChange={(e) => setFechaHastaControl(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <p className="text-xs text-slate-500">
                  Incluye el detalle de cada turno con diferencia y de cada
                  anulación o corrección de caja.
                </p>
                <button
                  onClick={handleGenerarReporteControlCaja}
                  disabled={loading}
                  className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "local" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesdeLocal}
                      onChange={(e) => setFechaDesdeLocal(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHastaLocal}
                      onChange={(e) => setFechaHastaLocal(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <p className="text-xs text-slate-500">
                  Cada caja se reporta en el local que tiene asignado en la pantalla Cajas.
                </p>
                <button
                  onClick={handleGenerarResumenLocal}
                  disabled={loading}
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "origen" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesdeOrigen}
                      onChange={(e) => setFechaDesdeOrigen(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHastaOrigen}
                      onChange={(e) => setFechaHastaOrigen(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Agrupar por
                  </label>
                  <div className="flex gap-2">
                    {(["dia", "semana", "mes"] as const).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setAgruparOrigenPor(opt)}
                        className={`flex-1 px-3 py-1.5 rounded-md text-sm font-medium border transition ${
                          agruparOrigenPor === opt
                            ? "bg-amber-600 text-white border-amber-600"
                            : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                        }`}
                      >
                        {opt === "dia" ? "Día" : opt === "semana" ? "Semana" : "Mes"}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  onClick={handleGenerarReporteOrigen}
                  disabled={loading}
                  className="w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "ranking" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesdeRank}
                      onChange={(e) => setFechaDesdeRank(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHastaRank}
                      onChange={(e) => setFechaHastaRank(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Top clientes
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={200}
                    value={limitRank}
                    onChange={(e) => setLimitRank(Math.max(5, parseInt(e.target.value, 10) || 5))}
                    className="w-32 px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                    disabled={loading}
                  />
                </div>
                <button
                  onClick={handleGenerarReporteRanking}
                  disabled={loading}
                  className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "ventas" && (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Cliente
                  </label>
                  <select
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                    value={clienteSeleccionado}
                    onChange={(e) => setClienteSeleccionado(e.target.value)}
                    disabled={loading}
                  >
                    <option value="TODOS">TODOS</option>
                    {clientes.map((cliente) => (
                      <option key={cliente.ClienteId} value={cliente.ClienteId}>
                        {cliente.ClienteNombre} {cliente.ClienteApellido}
                        {cliente.ClienteRUC ? ` - ${cliente.ClienteRUC}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesde}
                      onChange={(e) => setFechaDesde(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHasta}
                      onChange={(e) => setFechaHasta(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <button
                  onClick={handleGenerarReporteVentas}
                  disabled={loading}
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "movimientos" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesdeMov}
                      onChange={(e) => setFechaDesdeMov(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHastaMov}
                      onChange={(e) => setFechaHastaMov(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <button
                  onClick={handleGenerarReporteMovimientos}
                  disabled={loading}
                  className="w-full bg-blue-700 hover:bg-blue-800 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}

            {reporteActivo === "masvendidos" && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Desde
                    </label>
                    <input
                      type="date"
                      value={fechaDesdeTop}
                      onChange={(e) => setFechaDesdeTop(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Hasta
                    </label>
                    <input
                      type="date"
                      value={fechaHastaTop}
                      onChange={(e) => setFechaHastaTop(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-md text-sm"
                      disabled={loading}
                    />
                  </div>
                </div>
                <button
                  onClick={handleGenerarReporteMasVendidos}
                  disabled={loading}
                  className="w-full bg-indigo-700 hover:bg-indigo-800 text-white font-semibold py-2 rounded-md shadow-sm transition disabled:opacity-50"
                >
                  {loading ? "Generando…" : "Generar PDF"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ReportesPage;
