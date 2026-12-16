import { useState, useEffect, useRef, useCallback } from "react";
import SearchButton from "../../components/common/Input/SearchButton";
import "../../App.css";
import {
  getProductosPaginated,
  searchProductos,
} from "../../services/productos.service";
import ProductCard from "../../components/products/ProductCard";
import { useAuth } from "../../contexts/useAuth";
import PaymentModal from "../../components/common/PaymentModal";
import Swal from "sweetalert2";
import { confirmarVenta, devolverVenta } from "../../services/venta.service";
import { usePermiso } from "../../hooks/usePermiso";
import { PermissionDenied } from "../../components/common/ui";
import { resolveProductoImagen } from "../../utils/productImage";
import {
  getAllClientesSinPaginacion,
  createCliente,
} from "../../services/clientes.service";
import ClienteModal from "../../components/common/ClienteModal";
import type { Cliente } from "../../components/common/ClienteFormModal";
import { loadPdf } from "../../utils/lazyPdf";
import { getEstadoAperturaPorUsuario } from "../../services/registrodiariocaja.service";
import { getCajaById } from "../../services/cajas.service";
import { getLocalById } from "../../services/locales.service";
import { useLocation, useNavigate } from "react-router-dom";
import {
  getCuentaAbierta,
  type CobroCuentaState,
  type CuentaAbierta,
} from "../../services/cuentasAbiertas.service";
import ActionButton from "../../components/common/Button/ActionButton";
import PagoModal from "../../components/common/PagoModal";
import InvoicePrintModal from "../../components/common/InvoicePrintModal";
import { getCombos } from "../../services/combos.service";
import Pagination from "../../components/common/Pagination";
import {
  diferenciasCuenta,
  type LineaComparable,
} from "../../utils/cuentaAbiertaDiferencias";
import { agruparLineas } from "../../utils/cuentasAbiertasLineas";
import {
  formatMiles,
  generatePresupuestoPDF,
  type CarritoItem,
} from "../../utils/utils";

import type { Caja } from "../../types";

interface Combo {
  ComboId: number;
  ComboDescripcion: string;
  ProductoId: number;
  ComboCantidad: number;
  ComboPrecio: number;
  [key: string]: unknown;
}

export default function Sales() {
  const puedeLeerVentas = usePermiso("NUEVAVENTA", "leer");
  const [carrito, setCarrito] = useState<
    {
      id: number;
      nombre: string;
      precio: number;
      imagen: string;
      stock: number;
      cantidad: number;
      caja: boolean;
      cartItemId: number;
      // Precios guardados para no depender del array productos
      precioVenta: number;
      precioVentaMayorista: number;
      precioUnitario: number;
      // Productos "servicio" (cancha, pelota): precio editable por el cajero,
      // sin precio sugerido. `precioServicio` es el monto unitario que tipea.
      servicio: boolean;
      precioServicio: number;
      // Línea traída de una cuenta abierta: precio por unidad anotado, que
      // manda sobre el de lista, el mayorista y el combo.
      precioFijo?: number;
      // Línea traída de una cuenta abierta (con o sin precioFijo: las que
      // llegan al combo van sin él para que el combo se cobre como siempre).
      deCuenta?: boolean;
    }[]
  >([]);
  const [busqueda, setBusqueda] = useState("");
  const [busquedaDebounced, setBusquedaDebounced] = useState("");
  const [productos, setProductos] = useState<
    {
      ProductoId: number;
      ProductoCodigo: string;
      ProductoNombre: string;
      ProductoPrecioVenta: number;
      ProductoStock: number;
      HasImagen?: number | boolean;
      ProductoPrecioVentaMayorista: number;
      LocalId: string | number;
      ProductoPrecioUnitario: number;
      ProductoStockUnitario?: number;
      ProductoServicio?: number;
    }[]
  >([]);
  const [loading, setLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [refreshKey, setRefreshKey] = useState(0);
  const [pagination, setPagination] = useState({
    totalItems: 0,
    totalPages: 1,
    currentPage: 1,
    itemsPerPage: 10,
  });
  // const [modalPago, setModalPago] = useState(false);
  const { user } = useAuth();
  const [showModal, setShowModal] = useState(false);
  const [showInvoicePrintModal, setShowInvoicePrintModal] = useState(false);
  const [totalRest, setTotalRest] = useState(0);
  const [efectivo, setEfectivo] = useState(0);
  const [banco, setBanco] = useState(0);
  const [bancoDebito, setBancoDebito] = useState(0);
  const [bancoCredito, setBancoCredito] = useState(0);
  const [cuentaCliente, setCuentaCliente] = useState(0);
  const [voucher, setVoucher] = useState(0);
  const [ventaNroPOS, setVentaNroPOS] = useState("");
  const [printTicket, setPrintTicket] = useState(false);
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [showClienteModal, setShowClienteModal] = useState(false);
  const [clienteSeleccionado, setClienteSeleccionado] =
    useState<Cliente | null>({
      ClienteId: 1,
      ClienteNombre: "SIN NOMBRE MINORISTA",
      ClienteRUC: "",
      ClienteTelefono: "",
      ClienteTipo: "MI",
      UsuarioId: "",
      ClienteApellido: "",
      ClienteDireccion: "",
    });
  useState<Cliente | null>(null);
  const [cajaAperturada, setCajaAperturada] = useState<Caja | null>(null);
  const [localNombre, setLocalNombre] = useState("");
  const navigate = useNavigate();
  const location = useLocation();
  // Cuenta abierta que se está cobrando (viene de la pantalla Cuentas
  // abiertas). La venta la cierra al confirmarse.
  const [cuentaCobro, setCuentaCobro] = useState<{
    id: number;
    nombre: string;
    credito: boolean;
    // Líneas de la cuenta cargadas al carrito: si alguien anota o quita algo
    // antes de facturar, la API rechaza el cobro en vez de dejarlo sin cobrar.
    itemIds: number[];
    // Lo anotado, para avisar al cobrar si el carrito ya no coincide.
    anotado: LineaComparable[];
  } | null>(null);
  const [showPagoModal, setShowPagoModal] = useState(false);
  const [combos, setCombos] = useState<Combo[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<number | null>(
    null,
  );
  const [isDevolucion, setIsDevolucion] = useState(false);
  const cantidadRefs = useRef<{ [key: number]: HTMLInputElement | null }>({});
  const searchInputRef = useRef<HTMLInputElement>(null);
  const debounceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Flag para indicar "al llegar los próximos resultados de búsqueda, agregar
  // el primer producto al carrito". Se activa cuando el usuario presiona Enter
  // con una búsqueda pendiente de aplicarse (flujo tipo scanner de código de
  // barras / Enter tras tipear el nombre).
  const addFirstOnNextResultsRef = useRef(false);
  // Término escaneado pendiente. Lo usamos para verificar que los resultados
  // que llegan corresponden al código escaneado y no a un fetch previo (evita
  // agregar un producto incorrecto por una condición de carrera entre fetches).
  const pendingScanTermRef = useRef<string>("");
  // Término al que corresponde el array `productos` actualmente cargado. Se
  // actualiza recién cuando llega la respuesta del fetch. Se compara contra
  // `pendingScanTermRef` para saber si los productos visibles realmente son
  // los resultados del código escaneado (y no todavía los productos previos).
  const productosForTermRef = useRef<string>("");

  useEffect(() => {
    if (selectedProductId !== null && cantidadRefs.current[selectedProductId]) {
      cantidadRefs.current[selectedProductId]?.focus();
    }
  }, [selectedProductId, carrito.length]);

  // Focus automático en el campo de búsqueda al cargar la página
  useEffect(() => {
    if (searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, []);

  // Cobro de una cuenta abierta: sus líneas pasan al carrito con el precio
  // anotado. Se lee una sola vez y se limpia el state de la navegación para
  // que recargar la página no la vuelva a cargar.
  useEffect(() => {
    const st = location.state as CobroCuentaState | null;
    if (!st?.cuentaAbierta) return;
    navigate(location.pathname, { replace: true, state: null });
    void cargarCuentaEnCarrito(st.cuentaAbierta, st.credito, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Pone en el carrito las líneas vigentes de la cuenta. `recarga`: la cuenta
   * ya estaba cargada y cambió (alguien anotó o quitó); se conserva el
   * cliente que el cajero ya eligió y no se vuelve a pedir.
   */
  const cargarCuentaEnCarrito = async (c: CuentaAbierta, credito: boolean, recarga: boolean) => {
    const vigentes = c.items.filter((i) => i.CuentaAbiertaItemAnulado === "N");
    // Los combos se traen acá: al llegar desde Cobrar, la lista del montaje
    // puede no haber llegado todavía y el combo no se aplicaría.
    const listaCombos: Combo[] = await getCombos(1, 200)
      .then((d) => d.data || [])
      .catch(() => combos);
    setCombos(listaCombos);
    // Mismo producto al mismo precio en una sola línea, con su combo como en
    // la tarjeta y en el total de la cuenta (utils/cuentasAbiertasLineas).
    const grupos = agruparLineas(vigentes, listaCombos);
    setCuentaCobro({
      id: c.CuentaAbiertaId,
      nombre: c.CuentaAbiertaNombre,
      credito: credito,
      itemIds: vigentes.map((i) => i.CuentaAbiertaItemId),
      anotado: grupos.map((g) => ({
        productoId: g.productoId,
        nombre: g.nombre,
        cantidad: g.cantidad,
        total: g.total,
      })),
    });
    // Mismo producto al mismo precio, en una sola línea del carrito
    // ("1 × MUNICH" + "3 × MUNICH" → 4); itemIds lleva igual todas.
    setCarrito(
      grupos
        .map((g, idx) => {
          const precio = g.precio;
          const servicio = Number(g.ultimo.ProductoServicio) === 1;
          return {
            id: g.productoId,
            nombre: g.nombre,
            precio,
            imagen: resolveProductoImagen(g.productoId, false),
            stock: 0,
            cantidad: g.cantidad,
            caja: false,
            cartItemId: Date.now() + idx + Math.random(),
            precioVenta: precio,
            precioVentaMayorista: precio,
            precioUnitario: precio,
            // Servicio (cancha): el monto anotado queda como el tipeado, que
            // el cajero puede seguir corrigiendo como siempre.
            servicio,
            precioServicio: servicio ? precio : 0,
            deCuenta: true,
            // Con combo, sin precio fijo: el POS cobra el combo y lo marca en la venta.
            ...(servicio || g.combo ? {} : { precioFijo: precio }),
          };
        }),
    );
    if (c.ClienteId && c.ClienteId !== 1) {
      setClienteSeleccionado({
        ClienteId: c.ClienteId,
        ClienteNombre: c.cliente_nombre || c.CuentaAbiertaNombre,
        ClienteRUC: "",
        ClienteTelefono: "",
        ClienteTipo: "MI",
        UsuarioId: "",
        ClienteApellido: "",
        ClienteDireccion: "",
      });
    } else if (credito && !recarga) {
      // Para pasarla a su cuenta hace falta el cliente registrado.
      setShowClienteModal(true);
    }
  };

  /** Después de un cobro rechazado porque la cuenta cambió: la trae de nuevo. */
  const recargarCuenta = async (id: number, credito: boolean) => {
    try {
      const c = await getCuentaAbierta(id);
      if (c.CuentaAbiertaEstado !== "A") {
        await Swal.fire({
          icon: "info",
          titleText: `La cuenta de ${c.CuentaAbiertaNombre} ya no está abierta`,
          text: "Se cobró o se anuló mientras tanto. Revisala en Cuentas abiertas.",
        });
        setCarrito([]);
        setCuentaCobro(null);
        navigate("/cuentas-abiertas");
        return;
      }
      await cargarCuentaEnCarrito(c, credito, true);
      Swal.fire({
        icon: "success",
        title: "Cuenta recargada",
        text: "Revisá el carrito y cobrá de nuevo.",
        toast: true,
        position: "top-end",
        timer: 3000,
        showConfirmButton: false,
      });
    } catch (e) {
      Swal.fire({ icon: "error", title: "No se pudo recargar la cuenta", text: (e as { message?: string })?.message || "" });
    }
  };

  const agregarProducto = (producto: {
    id: number;
    nombre: string;
    precio: number;
    precioMayorista?: number;
    imagen: string;
    stock: number;
    precioUnitario?: number;
    servicio?: boolean;
  }) => {
    const tipo = clienteSeleccionado?.ClienteTipo || "MI";
    const precioFinal =
      tipo === "MA" && producto.precioMayorista !== undefined
        ? producto.precioMayorista
        : producto.precio;

    const precioSeguro = precioFinal ?? 0;
    const esServicio = !!producto.servicio;

    const nuevoCartItemId = Date.now() + Math.random();
    setCarrito([
      ...carrito,
      {
        ...producto,
        precio: precioSeguro,
        cantidad: 1,
        caja: false,
        cartItemId: nuevoCartItemId,
        // Guardar los precios originales para cálculos posteriores
        precioVenta: producto.precio,
        precioVentaMayorista: producto.precioMayorista ?? producto.precio,
        precioUnitario: producto.precioUnitario ?? producto.precio,
        // Servicio: el cajero ingresa el monto, arranca en 0 (sin sugerido).
        servicio: esServicio,
        precioServicio: 0,
      },
    ]);
    setSelectedProductId(nuevoCartItemId); // Focus en el input de cantidad del producto nuevo
  };

  const quitarProducto = (cartItemId: number) => {
    setCarrito(carrito.filter((p) => p.cartItemId !== cartItemId));
  };

  const cambiarCantidad = (cartItemId: number, cantidad: number) => {
    setCarrito(
      carrito.map((p) =>
        p.cartItemId === cartItemId
          ? { ...p, cantidad: Math.max(1, cantidad) }
          : p,
      ),
    );
  };

  // Función para obtener el precio unitario según el check Caja
  const obtenerPrecio = (p: (typeof carrito)[0]) => {
    if (p.precioFijo !== undefined) return p.precioFijo;
    // Servicio (cancha/pelota): precio unitario tipeado por el cajero.
    if (p.servicio) {
      return p.precioServicio;
    }
    // Usar los precios guardados en el carrito en lugar de buscar en productos
    if (p.caja) {
      return clienteSeleccionado?.ClienteTipo === "MA"
        ? p.precioVentaMayorista
        : p.precioVenta;
    } else {
      const combo = combos.find((c) => Number(c.ProductoId) === Number(p.id));
      if (combo) {
        // El precio unitario se calcula en base al combo
        return (
          calcularPrecioConCombo(p.id, p.cantidad, p.precioUnitario) /
          p.cantidad
        );
      }
      return p.precioUnitario;
    }
  };

  // Función para obtener el total según el check Caja
  const obtenerTotal = (p: (typeof carrito)[0]) => {
    if (p.precioFijo !== undefined) return p.precioFijo * p.cantidad;
    // Servicio (cancha/pelota): total = monto tipeado × cantidad.
    if (p.servicio) {
      return p.precioServicio * p.cantidad;
    }
    // Usar los precios guardados en el carrito en lugar de buscar en productos
    if (p.caja) {
      const precio =
        clienteSeleccionado?.ClienteTipo === "MA"
          ? p.precioVentaMayorista
          : p.precioVenta;
      return precio * p.cantidad;
    } else {
      const combo = combos.find((c) => Number(c.ProductoId) === Number(p.id));
      if (combo) {
        return calcularPrecioConCombo(p.id, p.cantidad, p.precioUnitario);
      }
      return p.precioUnitario * p.cantidad;
    }
  };

  const total = carrito.reduce((acc, p) => acc + obtenerTotal(p), 0);

  // Función para cargar productos con paginación
  const fetchProductos = useCallback(async () => {
    if (!cajaAperturada) return;

    setLoading(true);
    try {
      // El backend filtra por el local del usuario incluyendo los productos
      // "universales" (LocalId=0). Así la paginación ya devuelve exactamente
      // los ítems visibles y no quedan páginas incompletas.
      const localUsuario = Number(user?.LocalId);
      const filters = localUsuario ? { localIdOrZero: localUsuario } : undefined;
      const data = busquedaDebounced.trim()
        ? await searchProductos(
            busquedaDebounced.trim(),
            currentPage,
            itemsPerPage,
            undefined,
            undefined,
            filters,
          )
        : await getProductosPaginated(
            currentPage,
            itemsPerPage,
            undefined,
            undefined,
            filters,
          );

      setProductos(data.data || []);
      // Registrar a qué término corresponden estos productos, para que el
      // efecto que agrega el primer producto sepa que ya llegó la respuesta
      // del código escaneado (y no los productos previos).
      productosForTermRef.current = busquedaDebounced.trim();
      setPagination({
        totalItems: data.pagination?.totalItems || 0,
        totalPages: data.pagination?.totalPages || 1,
        currentPage: data.pagination?.currentPage || 1,
        itemsPerPage: data.pagination?.itemsPerPage || itemsPerPage,
      });
    } catch (error) {
      console.error("Error al cargar productos:", error);
      setProductos([]);
      productosForTermRef.current = busquedaDebounced.trim();
    } finally {
      setLoading(false);
    }
    // refreshKey se incrementa tras una venta para forzar el refetch de
    // productos (regenera la identidad del callback y dispara el useEffect
    // que llama a fetchProductos). No se lee dentro del cuerpo, por eso el
    // linter lo marca como innecesario — la dependencia es intencional.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    cajaAperturada,
    busquedaDebounced,
    currentPage,
    itemsPerPage,
    user?.LocalId,
    refreshKey,
  ]);

  // Cargar combos solo una vez al montar
  useEffect(() => {
    getCombos(1, 200).then((data) => setCombos(data.data || []));
  }, []);

  // Cargar productos cuando cambian las dependencias
  useEffect(() => {
    if (cajaAperturada) {
      fetchProductos();
    }
  }, [fetchProductos, cajaAperturada]);

  // Cuando el usuario presiona Enter con una búsqueda pendiente, esperamos a
  // que lleguen los resultados y agregamos el primer producto. Dejamos el
  // input limpio y con foco para encadenar múltiples escaneos/búsquedas.
  useEffect(() => {
    if (!addFirstOnNextResultsRef.current) return;
    if (loading) return;
    // Solo agregar cuando los productos actualmente cargados corresponden al
    // término escaneado. `productosForTermRef` se actualiza recién cuando el
    // fetch del término pendiente termina; mientras tanto sigue con el valor
    // del fetch anterior, lo que evita agregar un producto de la página vieja.
    if (pendingScanTermRef.current.trim() !== productosForTermRef.current)
      return;
    addFirstOnNextResultsRef.current = false;
    pendingScanTermRef.current = "";
    agregarPrimerProductoVisible();
    setBusqueda("");
    searchInputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, productos]);

  // Efecto para buscar cuando cambia el término de búsqueda (con debounce)
  useEffect(() => {
    if (!cajaAperturada) return;

    // Cancelar timeout anterior si existe
    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
    }

    const timeoutId = setTimeout(() => {
      // Resetear página y aplicar término juntos, en un mismo batch, para que
      // fetchProductos se dispare una sola vez con el estado coherente y no
      // produzca un fetch intermedio con el término viejo (causa del bug en
      // que se agregaba al carrito el primer producto de la página 1 sin
      // filtrar).
      setCurrentPage(1);
      setBusquedaDebounced(busqueda);
      debounceTimeoutRef.current = null;
    }, 500); // Debounce de 500ms

    debounceTimeoutRef.current = timeoutId;

    return () => {
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
        debounceTimeoutRef.current = null;
      }
    };
  }, [busqueda, cajaAperturada]);

  // Cargar clientes solo cuando se abre el modal
  useEffect(() => {
    if (showClienteModal) {
      getAllClientesSinPaginacion()
        .then((data) => {
          setClientes(data.data || []);
        })
        .catch(() =>
          setClientes([
            {
              ClienteId: 1,
              ClienteRUC: "",
              ClienteNombre: "SIN NOMBRE MINORISTA",
              ClienteApellido: "",
              ClienteDireccion: "",
              ClienteTelefono: "",
              ClienteTipo: "MI",
              UsuarioId: "",
            },
          ]),
        );
    }
  }, [showClienteModal]);

  const handleCreateCliente = async (clienteData: Cliente) => {
    try {
      const nuevoCliente = await createCliente({
        ClienteId: clienteData.ClienteId,
        ClienteRUC: clienteData.ClienteRUC,
        ClienteNombre: clienteData.ClienteNombre,
        ClienteApellido: clienteData.ClienteApellido,
        ClienteDireccion: clienteData.ClienteDireccion,
        ClienteTelefono: clienteData.ClienteTelefono,
        ClienteTipo: clienteData.ClienteTipo,
        ClienteSexo: clienteData.ClienteSexo || "",
        ClienteFechaNacimiento: clienteData.ClienteFechaNacimiento || null,
        UsuarioId: clienteData.UsuarioId
          ? String(clienteData.UsuarioId).trim()
          : "",
      });
      // Recargar la lista de clientes
      const response = await getAllClientesSinPaginacion();
      setClientes(response.data || []);
      // Seleccionar el nuevo cliente creado
      if (nuevoCliente.data) {
        setClienteSeleccionado(nuevoCliente.data);
        setShowClienteModal(false);
      }
      Swal.fire({
        icon: "success",
        title: "Cliente creado exitosamente",
        text: "El cliente ha sido creado y seleccionado",
      });
    } catch (error) {
      console.error("Error al crear cliente:", error);
      Swal.fire({
        icon: "error",
        title: "Error al crear cliente",
        text: "Hubo un problema al crear el cliente",
      });
    }
  };

  useEffect(() => {
    if (!clienteSeleccionado) return;
    setCarrito((carritoActual) =>
      carritoActual.map((item) => {
        // Usar los precios guardados en el carrito
        const tipo = clienteSeleccionado.ClienteTipo;
        const nuevoPrecio =
          tipo === "MA" ? item.precioVentaMayorista : item.precioVenta;
        return { ...item, precio: nuevoPrecio ?? 0 };
      }),
    );
  }, [clienteSeleccionado]);

  // Simulación de items y cliente seleccionados (ajusta según tu lógica real)
  const cartItems = carrito.map((p) => ({
    id: p.id,
    nombre: p.nombre,
    quantity: p.cantidad,
    salePrice: p.precio,
    price: p.precio,
    unidad: "U",
    totalPrice: obtenerTotal(p),
  }));

  function getSubtotal(items: Array<{ totalPrice: number }>): number {
    return items.reduce(
      (acc: number, item: { totalPrice: number }) => acc + item.totalPrice,
      0,
    );
  }

  function calcularPrecioConCombo(
    productoId: number,
    cantidad: number,
    precioUnitario: number,
  ) {
    const combo = combos.find(
      (c) => Number(c.ProductoId) === Number(productoId),
    );
    if (!combo) return cantidad * precioUnitario;
    const comboCantidad = Number(combo.ComboCantidad);
    const comboPrecio = Number(combo.ComboPrecio);
    if (cantidad < comboCantidad) {
      return cantidad * precioUnitario;
    }
    const cantidadCombos = Math.floor(cantidad / comboCantidad);
    const cantidadRestante = cantidad % comboCantidad;
    return cantidadCombos * comboPrecio + cantidadRestante * precioUnitario;
  }

  /**
   * "Pagar". Si se está cobrando una cuenta abierta y el carrito ya no
   * coincide con lo anotado (se quitó o cambió algo), avisa la diferencia
   * antes de seguir: al confirmar, la cuenta se cierra y lo quitado no se cobra.
   */
  const abrirPago = async () => {
    if (cuentaCobro && !isDevolucion) {
      const difs = diferenciasCuenta(
        cuentaCobro.anotado,
        carrito.map((p) => ({
          productoId: Number(p.id),
          nombre: p.nombre,
          cantidad: Number(p.cantidad),
          total: obtenerTotal(p),
        })),
      );
      if (difs.length > 0) {
        // Punto de miles también en 4 cifras ("8.000"; es-ES no agrupa 8000).
        const gs = (n: number) =>
          `Gs. ${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
        const esc = (t: string) =>
          t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
        const totalAnotado = cuentaCobro.anotado.reduce((a, l) => a + l.total, 0);
        const filas = difs
          .map(
            (d) =>
              `<tr><td style="text-align:left">${esc(d.nombre)}</td>` +
              `<td>${d.anotado.cantidad} · ${gs(d.anotado.total)}</td>` +
              `<td>${d.enCarrito.cantidad} · ${gs(d.enCarrito.total)}</td></tr>`,
          )
          .join("");
        const r = await Swal.fire({
          icon: "warning",
          title: "El carrito no coincide con lo anotado",
          html:
            `<p>La cuenta de <b>${esc(cuentaCobro.nombre)}</b> se va a cerrar con lo que está en el carrito; ` +
            `lo que falte no se cobra.</p>` +
            `<table style="width:100%;margin-top:8px;font-size:14px">` +
            `<thead><tr><th style="text-align:left">Producto</th><th>Anotado</th><th>En el carrito</th></tr></thead>` +
            `<tbody>${filas}</tbody></table>` +
            `<p style="margin-top:8px">Total anotado: <b>${gs(totalAnotado)}</b> · ` +
            `En el carrito: <b>${gs(total)}</b></p>`,
          showCancelButton: true,
          confirmButtonText: "Cobrar igual",
          cancelButtonText: "Volver al carrito",
          focusCancel: true,
        });
        if (!r.isConfirmed) return;
      }
    }
    setShowModal(true);
  };

  const sendRequest = async () => {
    // Los servicios (cancha/pelota) no tienen precio sugerido: el cajero debe
    // ingresar el monto. No dejamos confirmar con monto 0.
    const servicioSinPrecio = carrito.find(
      (p) => p.servicio && (!p.precioServicio || p.precioServicio <= 0),
    );
    if (servicioSinPrecio) {
      setShowModal(false);
      await Swal.fire({
        icon: "warning",
        title: "Falta el precio",
        text: `Ingresá el monto a cobrar por "${servicioSinPrecio.nombre}".`,
      });
      return;
    }

    if (
      cuentaCobro &&
      !isDevolucion &&
      Number(cuentaCliente) > 0 &&
      Number(clienteSeleccionado?.ClienteId) === 1
    ) {
      setShowModal(false);
      await Swal.fire({
        icon: "warning",
        title: "Elegí el cliente",
        text: `Para pasar la cuenta de ${cuentaCobro.nombre} a crédito elegí o registrá al cliente (no puede ser SIN NOMBRE).`,
      });
      setShowClienteModal(true);
      return;
    }

    // Hora local del navegador. El parche UTC-4 viejo era para compensar un
    // bug del JVM/Tomcat de GeneXus que sumaba 1h al guardar; ahora vamos a
    // Node/PG directo y no hace falta.
    const fechaAjustada = new Date();

    const SDTProductoItem = carrito.map((p) => {
      const combo = combos.find((c) => Number(c.ProductoId) === Number(p.id));
      // Usar el precio unitario guardado en el carrito
      const precioUnitario = p.precioUnitario;
      const comboCantidad = combo ? Number(combo.ComboCantidad) : 0;
      const totalCombo = calcularPrecioConCombo(
        p.id,
        p.cantidad,
        precioUnitario,
      );
      const esCombo =
        combo && !p.caja && p.precioFijo === undefined && p.cantidad >= comboCantidad;
      return {
        ClienteId: clienteSeleccionado?.ClienteId,
        Producto: {
          ProductoId: p.id,
          VentaProductoCantidad: p.cantidad,
          ProductoPrecioVenta: p.precio,
          ProductoUnidad: p.caja ? "C" : "U",
          VentaProductoPrecioTotal: obtenerTotal(p),
          Combo: esCombo ? "S" : "N",
          ComboPrecio: esCombo ? totalCombo : 0,
        },
      };
    });

    // Determinar si es venta o devolución
    const isDevolucionMode = isDevolucion;

    // Timestamp ISO YYYY-MM-DDTHH:MM:SS para que registrodiariocaja y
    // venta.VentaFecha guarden la hora real (el ajuste UTC-4 ya se aplicó
    // sobre fechaAjustada arriba).
    const pad = (n: number) => String(n).padStart(2, "0");
    const fechaIso =
      `${fechaAjustada.getFullYear()}-${pad(fechaAjustada.getMonth() + 1)}-` +
      `${pad(fechaAjustada.getDate())}T${pad(fechaAjustada.getHours())}:` +
      `${pad(fechaAjustada.getMinutes())}:${pad(fechaAjustada.getSeconds())}`;

    try {
      if (isDevolucionMode) {
        await devolverVenta({
          VentaFecha: fechaIso,
          AlmacenOrigenId: Number(user?.LocalId),
          CajaId: Number(cajaAperturada?.CajaId),
          UsuarioId: String(user?.id ?? ""),
          Total2: getSubtotal(cartItems),
          Productos: SDTProductoItem.map((item) => ({
            ProductoId: Number(item.Producto.ProductoId),
            VentaProductoCantidad: Number(item.Producto.VentaProductoCantidad),
            ProductoUnidad: item.Producto.ProductoUnidad as "U" | "C",
          })),
        });
      } else {
        await confirmarVenta({
          VentaFecha: fechaIso,
          AlmacenOrigenId: Number(user?.LocalId),
          ClienteId: Number(clienteSeleccionado?.ClienteId),
          CajaId: Number(cajaAperturada?.CajaId),
          UsuarioId: String(user?.id ?? ""),
          VentaPagoTipo: "E",
          VentaNroFactura: 0,
          VentaTimbrado: 0,
          VentaNroPOS:
            bancoDebito > 0 || bancoCredito > 0
              ? ventaNroPOS.trim() || "0"
              : "0",
          Pagos: {
            Efectivo: Number(efectivo) + Number(totalRest),
            Banco: Number(bancoDebito) + Number(bancoCredito),
            CuentaCliente: Number(cuentaCliente),
            Voucher: Number(voucher),
            Transferencia: Number(banco),
          },
          Productos: SDTProductoItem.map((item) => ({
            ProductoId: Number(item.Producto.ProductoId),
            VentaProductoCantidad: Number(item.Producto.VentaProductoCantidad),
            ProductoUnidad: item.Producto.ProductoUnidad as "U" | "C",
            VentaProductoPrecioTotal: Number(
              item.Producto.VentaProductoPrecioTotal
            ),
            Combo: item.Producto.Combo === "S",
            ComboPrecio: Number(item.Producto.ComboPrecio),
          })),
          ...(cuentaCobro
            ? { CuentaAbiertaId: cuentaCobro.id, CuentaAbiertaItems: cuentaCobro.itemIds }
            : {}),
        });
      }
      if (printTicket) {
        await generateTicketPDF();
      }

      const successMessage = isDevolucionMode
        ? "Devolución realizada con éxito!"
        : "Venta realizada con éxito!";

      Swal.fire({
        title: successMessage,
        icon: "success",
        timer: 1000,
        showConfirmButton: false,
        allowOutsideClick: false,
        allowEscapeKey: false,
      }).then(() => {
        setCarrito([]);
        setSelectedProductId(null);
        setBusqueda("");
        setBusquedaDebounced("");
        setCurrentPage(1);
        setShowInvoicePrintModal(false);
        setClienteSeleccionado({
          ClienteId: 1,
          ClienteNombre: "SIN NOMBRE MINORISTA",
          ClienteRUC: "",
          ClienteTelefono: "",
          ClienteTipo: "MI",
          UsuarioId: "",
          ClienteApellido: "",
          ClienteDireccion: "",
        });
        setRefreshKey((k) => k + 1);
        searchInputRef.current?.focus();
        if (cuentaCobro && !isDevolucionMode) {
          setCuentaCobro(null);
          navigate("/cuentas-abiertas");
        }
      });
    } catch (error) {
      console.error(error);
      const fallo = error as { message?: string; status?: number };
      if (cuentaCobro && !isDevolucionMode && fallo?.status === 409) {
        // La cuenta cambió (o se cerró) desde que se cargó: ofrecer traerla de nuevo.
        const cobro = cuentaCobro;
        Swal.fire({
          icon: "warning",
          title: "No se cobró",
          text: fallo.message || "La cuenta cambió desde que la cargaste.",
          showCancelButton: true,
          confirmButtonText: "Recargar la cuenta",
          cancelButtonText: "Cerrar",
        }).then((r) => {
          if (r.isConfirmed) recargarCuenta(cobro.id, cobro.credito);
        });
      } else Swal.fire({
        icon: "error",
        title: "Error",
        text: isDevolucionMode
          ? "Error al realizar la devolución"
          : cuentaCobro
            ? (error as { message?: string })?.message || "Error al realizar la venta"
            : "Error al realizar la venta",
      });
    }
    // Limpiar estados de pago
    setEfectivo(0);
    setBanco(0);
    setBancoDebito(0);
    setBancoCredito(0);
    setCuentaCliente(0);
    setVoucher(0);
    setVentaNroPOS("");
    setTotalRest(0);
    setPrintTicket(false);
    setShowModal(false);
    setIsDevolucion(false); // Resetear el checkbox de devolución
  };

  const generateTicketPDF = async () => {
    const { jsPDF, autoTable } = await loadPdf();
    // Crear una instancia de jsPDF con un tamaño personalizado (80mm de ancho)
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: [80, 297], // 80mm de ancho y 297mm de alto (A4 cortado)
    });

    const fechaActual = new Date();
    const dia = String(fechaActual.getDate()).padStart(2, "0");
    const mes = String(fechaActual.getMonth() + 1).padStart(2, "0");
    const año = fechaActual.getFullYear().toString().slice(-2);
    const horas = String(fechaActual.getHours()).padStart(2, "0");
    const minutos = String(fechaActual.getMinutes()).padStart(2, "0");
    const segundos = String(fechaActual.getSeconds()).padStart(2, "0");

    const fechaFormateada = `${dia}/${mes}/${año}`;
    const horaFormateada = `${horas}:${minutos}:${segundos}`;

    // Configuración inicial
    doc.setFontSize(8); // Tamaño de fuente más pequeño
    doc.setFont("helvetica", "normal");

    // Encabezado del ticket
    doc.text("Auto Shop Alonso", 0, 15);
    doc.text("BODEGA", 0, 20);
    doc.text("Bernardino Caballero c/ Antequera, Ypacaraí", 0, 25);
    doc.text("Teléfono: +595 892 784989", 0, 30);
    doc.text(`Fecha: ${fechaFormateada} - Hora: ${horaFormateada}`, 0, 35);
    doc.text(
      clienteSeleccionado?.ClienteRUC
        ? "RUC: " + clienteSeleccionado.ClienteRUC
        : "RUC: SIN RUC",
      0,
      40,
    );
    doc.text(
      "Cliente: " +
        (clienteSeleccionado?.ClienteNombre +
          " " +
          clienteSeleccionado?.ClienteApellido || ""),
      0,
      45,
    );

    // Línea separadora
    doc.setLineWidth(0.2); // Línea más delgada
    doc.line(0, 48, 75, 48); // Ajustar el ancho de la línea

    // Encabezados de la tabla
    const headers = [["Desc.", "Cant", "Precio", "Total"]];

    // Datos de la tabla
    const tableData = carrito.map((p) => {
      // Usar los precios guardados en el carrito
      let precioUnitario = 0;
      let precioLabel = "";
      let totalLinea = 0;
      if (p.precioFijo !== undefined) {
        // Línea de una cuenta abierta: el precio anotado, como se cobra.
        precioUnitario = p.precioFijo;
        precioLabel = "Unidad";
        totalLinea = p.precioFijo * p.cantidad;
      } else if (p.servicio) {
        // Servicio (cancha/pelota): precio tipeado por el cajero.
        precioUnitario = p.precioServicio;
        precioLabel = "Servicio";
        totalLinea = p.precioServicio * p.cantidad;
      } else if (p.caja) {
        // Caja: precio minorista o mayorista
        precioUnitario =
          clienteSeleccionado?.ClienteTipo === "MA"
            ? p.precioVentaMayorista
            : p.precioVenta;
        precioLabel = `Caja (${
          clienteSeleccionado?.ClienteTipo === "MA" ? "Mayorista" : "Minorista"
        })`;
        totalLinea = precioUnitario * p.cantidad;
      } else {
        // Unidad: puede aplicar combo
        const combo = combos.find((c) => Number(c.ProductoId) === Number(p.id));
        if (combo && p.cantidad >= combo.ComboCantidad) {
          // Aplica combo
          precioUnitario = p.precioUnitario;
          precioLabel = `Unidad (Combo)`;
          totalLinea = calcularPrecioConCombo(p.id, p.cantidad, precioUnitario);
        } else {
          // Solo unidad
          precioUnitario = p.precioUnitario;
          precioLabel = `Unidad`;
          totalLinea = precioUnitario * p.cantidad;
        }
      }
      return [
        p.nombre,
        p.cantidad,
        `Gs. ${precioUnitario.toLocaleString("es-ES")}\n${precioLabel}`,
        `Gs. ${totalLinea.toLocaleString("es-ES")}`,
      ];
    });

    // Agregar la tabla al PDF
    autoTable(doc, {
      head: headers,
      body: tableData,
      startY: 50,
      theme: "plain",
      styles: {
        fontSize: 7,
        textColor: [0, 0, 0],
        fillColor: [255, 255, 255],
      },
      // headStyles: { fillColor: [200, 200, 200] },
      columnStyles: {
        0: { cellWidth: 30 },
        1: { cellWidth: 9 },
        2: { cellWidth: 14 },
        3: { cellWidth: 20 },
      },
      margin: { left: 0 }, // Margen izquierdo
    });

    // Total de la compra
    const totalCost = carrito.reduce(
      (sum, item) => sum + obtenerTotal(item),
      0,
    );
    const lastAutoTable = (
      doc as unknown as { lastAutoTable: { finalY: number } }
    ).lastAutoTable;
    doc.text(
      `Total a Pagar Gs. ${totalCost.toLocaleString("es-ES")}`,
      0,
      lastAutoTable.finalY + 5,
    );

    // Pie de página
    doc.text("--GRACIAS POR SU PREFERENCIA--", 0, lastAutoTable.finalY + 10);

    // Guardar el PDF
    doc.save("ticket_venta.pdf");
  };

  useEffect(() => {
    const fetchCaja = async () => {
      if (!user?.id) return;
      try {
        const estado = await getEstadoAperturaPorUsuario(user.id);
        if (estado.cajaId && estado.aperturaId > estado.cierreId) {
          const caja = await getCajaById(estado.cajaId);
          setCajaAperturada(caja);
        } else {
          Swal.fire({
            icon: "warning",
            title: "Caja no aperturada",
            text: "Debes aperturar una caja antes de realizar ventas.",
            confirmButtonColor: "#2563eb",
          }).then(() => {
            navigate("/apertura-cierre-caja");
          });
          setCajaAperturada(null);
        }
      } catch {
        setCajaAperturada(null);
      }
    };
    fetchCaja();
  }, [user, navigate]);

  useEffect(() => {
    if (user?.LocalId) {
      getLocalById(user.LocalId)
        .then((data) => {
          setLocalNombre(data.LocalNombre || "");
        })
        .catch(() => setLocalNombre(""));
    } else {
      setLocalNombre("");
    }
  }, [user?.LocalId]);

  const handleTecladoNumerico = (valor: string | number) => {
    if (selectedProductId === null) return;
    setCarrito((prev) =>
      prev.map((item) => {
        if (item.cartItemId !== selectedProductId) return item;
        let nuevaCantidad = String(item.cantidad);
        if (valor === "C" || valor === "c") {
          nuevaCantidad = "0";
        } else if (valor === "←") {
          nuevaCantidad =
            nuevaCantidad.length > 1 ? nuevaCantidad.slice(0, -1) : "0";
        } else {
          // Solo permitir números
          if (/^\d+$/.test(String(valor))) {
            nuevaCantidad = nuevaCantidad + valor;
          }
        }
        return { ...item, cantidad: Math.max(0, Number(nuevaCantidad)) };
      }),
    );
  };

  // --- Generar PDF de Presupuesto ---
  const handlePresupuestoPDF = () => {
    // Convertir el carrito al formato esperado por la función de utils
    const carritoItems: CarritoItem[] = carrito.map((item) => ({
      nombre: item.nombre,
      cantidad: item.cantidad,
      precio: item.servicio ? item.precioServicio : item.precio,
    }));

    generatePresupuestoPDF(carritoItems, clienteSeleccionado || undefined);
  };

  // --- Función para manejar ENTER en la búsqueda ---
  // Aplica la búsqueda inmediatamente (salteando el debounce) y agrega el
  // primer producto de la lista filtrada al carrito. Si los resultados ya
  // están listos para el término actual, los agrega en el acto; si todavía
  // no llegaron, deja un flag para agregarlos al completar el próximo fetch.
  const handleSearchSubmit = () => {
    if (!cajaAperturada) return;

    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
      debounceTimeoutRef.current = null;
    }

    // Sin término de búsqueda: solo sincronizamos el debounce (no agregamos
    // nada — evitamos agregar un producto arbitrario de la lista sin filtrar).
    if (!busqueda.trim()) {
      setCurrentPage(1);
      setBusquedaDebounced(busqueda);
      return;
    }

    // Solo autoseleccionar el primer resultado cuando el término es un código
    // (solo dígitos). Para búsquedas por nombre dejamos que el usuario elija.
    const esCodigo = /^\d+$/.test(busqueda.trim());
    if (!esCodigo) {
      setCurrentPage(1);
      setBusquedaDebounced(busqueda);
      return;
    }

    // Si los resultados actuales ya corresponden al término tipeado, agregar
    // el primer producto inmediatamente y limpiar el input para el próximo
    // escaneo/búsqueda.
    if (busqueda === busquedaDebounced && !loading) {
      agregarPrimerProductoVisible();
      setBusqueda("");
      return;
    }

    // Todavía no hay resultados para este término: disparar la búsqueda y
    // dejar flag para que el useEffect agregue el primer producto al llegar.
    addFirstOnNextResultsRef.current = true;
    pendingScanTermRef.current = busqueda;
    setCurrentPage(1);
    setBusquedaDebounced(busqueda);
  };

  // Agrega el primer producto visible al carrito (helper compartido por el
  // Enter inmediato y por el efecto que espera los resultados asíncronos).
  const agregarPrimerProductoVisible = () => {
    if (productos.length === 0) return;
    const p = productos[0];
    agregarProducto({
      id: p.ProductoId,
      nombre: p.ProductoNombre,
      precio: p.ProductoPrecioVenta,
      precioMayorista: p.ProductoPrecioVentaMayorista,
      imagen: resolveProductoImagen(p.ProductoId, p.HasImagen),
      stock: p.ProductoStock,
      precioUnitario: p.ProductoPrecioUnitario,
      servicio: !!p.ProductoServicio,
    });
  };

  if (!puedeLeerVentas)
    return <PermissionDenied resource="la pantalla de ventas" />;

  return (
    <div className="flex h-screen bg-[#f5f8ff]">
      {/* Lado Izquierdo */}
      <div className="flex-1 bg-[#f5f8ff] p-4 flex flex-col justify-between">
        <div className="bg-white rounded-xl shadow-lg p-0 mb-4 flex flex-col max-h-[80vh] overflow-hidden">
          {cuentaCobro && (
            <div className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-900">
              <span>
                {cuentaCobro.credito ? "Pasando a crédito" : "Cobrando"} la cuenta de{" "}
                <strong>{cuentaCobro.nombre}</strong>
                {cuentaCobro.credito
                  ? ": elegí el cliente y en el pago usá Cuenta cliente."
                  : ". Al confirmar el pago la cuenta queda cerrada."}
              </span>
              <button
                type="button"
                className="shrink-0 rounded border border-amber-300 px-3 py-1 font-medium hover:bg-amber-100"
                onClick={() => {
                  setCuentaCobro(null);
                  setCarrito([]);
                  navigate("/cuentas-abiertas");
                }}
              >
                Volver a cuentas
              </button>
            </div>
          )}
          <div className="flex-1 overflow-y-auto">
            <table className="w-full border-separate border-spacing-0">
              <thead>
                <tr className="text-left bg-[#f5f8ff]">
                  <th className="py-4 pl-6 font-semibold text-[15px]">
                    Nombre
                  </th>
                  <th className="py-4 font-semibold text-[15px]">Cantidad</th>
                  <th className="py-4 font-semibold text-[15px]">
                    Precio Uni.
                  </th>
                  <th className="py-4 pr-6 font-semibold text-[15px]">Total</th>
                </tr>
              </thead>
              <tbody>
                {carrito.map((p, idx) => (
                  <tr
                    key={p.cartItemId}
                    className={`${
                      p.cartItemId === selectedProductId
                        ? "bg-gray-50 border-gray-300"
                        : idx !== carrito.length - 1
                          ? "border-b border-gray-200"
                          : ""
                    } transition-colors`}
                    onClick={() => {
                      setSelectedProductId(p.cartItemId);
                      setTimeout(() => {
                        cantidadRefs.current[p.cartItemId]?.focus();
                      }, 0);
                    }}
                  >
                    <td className="py-3 pl-6 align-middle">
                      <div className="flex items-center gap-4">
                        <img
                          src={p.imagen}
                          alt={p.nombre}
                          className="w-14 h-14 object-contain rounded-lg bg-[#f5f8ff] shadow"
                        />
                        <div>
                          <div className="font-bold text-[17px] text-[#222] leading-tight">
                            {p.nombre}
                          </div>
                          <div
                            className="text-red-600 text-sm mt-1 cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              quitarProducto(p.cartItemId);
                            }}
                          >
                            Eliminar
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 align-middle">
                      <div className="flex flex-col items-center gap-1">
                        <div className="flex items-center gap-1">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              cambiarCantidad(p.cartItemId, p.cantidad - 1);
                              setSelectedProductId(p.cartItemId);
                            }}
                            className="w-8 h-8 border border-gray-300 rounded bg-gray-50 text-gray-700 text-lg font-bold flex items-center justify-center hover:bg-gray-100"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            value={p.cantidad}
                            min={0}
                            className="w-10 h-8 text-center border border-gray-300 rounded bg-gray-50 text-base font-semibold text-[#222] mx-1"
                            readOnly
                            ref={(el) => {
                              cantidadRefs.current[p.cartItemId] = el || null;
                            }}
                            tabIndex={0}
                            onFocus={() => setSelectedProductId(p.cartItemId)}
                            onKeyDown={(e) => {
                              if (selectedProductId !== p.cartItemId) return;
                              if (e.key >= "0" && e.key <= "9") {
                                e.preventDefault();
                                handleTecladoNumerico(e.key);
                              } else if (e.key === "Backspace") {
                                e.preventDefault();
                                handleTecladoNumerico("←");
                              } else if (e.key.toLowerCase() === "c") {
                                e.preventDefault();
                                handleTecladoNumerico("C");
                              } else if (e.key === "ArrowUp") {
                                e.preventDefault();
                                cambiarCantidad(p.cartItemId, p.cantidad + 1);
                              } else if (e.key === "ArrowDown") {
                                e.preventDefault();
                                cambiarCantidad(p.cartItemId, p.cantidad - 1);
                              }
                            }}
                          />
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              cambiarCantidad(p.cartItemId, p.cantidad + 1);
                              setSelectedProductId(p.cartItemId);
                            }}
                            className="w-8 h-8 border border-gray-300 rounded bg-gray-50 text-gray-700 text-lg font-bold flex items-center justify-center hover:bg-gray-100"
                          >
                            +
                          </button>
                        </div>
                        {/* El check "Caja" no aplica a servicios (cancha/pelota) ni a
                            líneas de una cuenta abierta (su precio anotado es por unidad). */}
                        {!p.servicio && p.precioFijo === undefined && !p.deCuenta && (
                          <div className="flex items-center mt-1">
                            <input
                              type="checkbox"
                              id={`caja-checkbox-${p.cartItemId}`}
                              checked={p.caja}
                              onChange={() =>
                                setCarrito(
                                  carrito.map((item) =>
                                    item.cartItemId === p.cartItemId
                                      ? { ...item, caja: !item.caja }
                                      : item,
                                  ),
                                )
                              }
                              className="cursor-pointer"
                            />
                            <label
                              htmlFor={`caja-checkbox-${p.cartItemId}`}
                              className="text-lg text-gray-700 cursor-pointer select-none font-medium"
                            >
                              Caja
                            </label>
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="py-3 align-middle text-right font-medium text-[17px] text-gray-700">
                      {p.servicio ? (
                        <input
                          type="number"
                          min={0}
                          // Vacío cuando es 0 para que el cajero vea que debe
                          // ingresar el monto (no hay precio sugerido).
                          value={p.precioServicio === 0 ? "" : p.precioServicio}
                          placeholder="0"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setCarrito(
                              carrito.map((item) =>
                                item.cartItemId === p.cartItemId
                                  ? { ...item, precioServicio: val }
                                  : item,
                              ),
                            );
                          }}
                          className="w-28 h-9 text-right border border-blue-300 rounded bg-blue-50 px-2 text-[17px] font-semibold text-[#222] focus:ring-2 focus:ring-blue-400 focus:outline-none"
                        />
                      ) : (
                        <>Gs. {formatMiles(obtenerPrecio(p))}</>
                      )}
                    </td>
                    <td className="py-3 pr-6 align-middle text-right font-medium text-[17px] text-gray-700">
                      Gs. {formatMiles(obtenerTotal(p))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        {/* Pad numérico y botón pagar - NUEVO DISEÑO TAILWIND */}
        <div className="bg-white rounded-xl shadow p-4">
          {/* Checkbox de Devolución */}
          <div className="flex items-center mb-3 p-2 bg-red-50 border border-red-200 rounded-lg">
            <input
              type="checkbox"
              id="devolucion-checkbox"
              checked={isDevolucion}
              onChange={(e) => setIsDevolucion(e.target.checked)}
              className="w-4 h-4 text-red-600 bg-gray-100 border-gray-300 rounded focus:ring-red-500 focus:ring-2 cursor-pointer"
            />
            <label
              htmlFor="devolucion-checkbox"
              className="ml-2 text-sm font-medium text-red-700 cursor-pointer select-none"
            >
              {isDevolucion ? "🔴 MODO DEVOLUCIÓN" : "⚪ MODO VENTA"}
            </label>
          </div>
          {/* Total */}
          <div className="flex justify-between items-center mb-3">
            <span className="font-bold text-lg">Total</span>
            <span
              className={`font-semibold text-lg ${
                isDevolucion ? "text-red-500" : "text-blue-500"
              }`}
            >
              Gs. {formatMiles(total)}
            </span>
          </div>
          {/* Grid de botones */}
          <div className="grid grid-cols-3 gap-4 mb-3">
            {/* Botón Pagar/Devolver grande */}
            <button
              className={`text-white font-semibold rounded-lg flex items-center justify-center text-lg h-[100px] border-2 transition cursor-pointer ${
                isDevolucion
                  ? "bg-red-500 border-red-500 hover:bg-red-600"
                  : "bg-blue-500 border-blue-500 hover:bg-blue-600"
              }`}
              onClick={abrirPago}
            >
              {isDevolucion ? "Devolver" : "Pagar"}
            </button>
            {/* Botón Presupuesto */}
            <button
              className="bg-white border border-gray-200 rounded-lg text-gray-700 font-medium text-lg h-[100px] flex items-center justify-center hover:bg-gray-100 transition"
              onClick={handlePresupuestoPDF}
            >
              Presupuesto
            </button>
            {/* Botón Imprimir Factura */}
            <button
              className="bg-green-500 border border-green-500 rounded-lg text-white font-medium text-lg h-[100px] flex items-center justify-center hover:bg-green-600 transition"
              onClick={() => setShowInvoicePrintModal(true)}
            >
              Imprimir Factura
            </button>
          </div>
          {/* Recuadro inferior para el nombre del cliente */}
          <div className="mt-2">
            <button
              className="w-full bg-gray-50 border border-gray-200 rounded-lg py-2 text-center text-gray-700 font-semibold text-base tracking-wide hover:bg-blue-100 transition cursor-pointer"
              onClick={() => setShowClienteModal(true)}
            >
              {clienteSeleccionado
                ? `${clienteSeleccionado.ClienteNombre} ${
                    clienteSeleccionado.ClienteApellido || ""
                  }`
                : clientes[0]
                  ? `${clientes[0].ClienteNombre} ${
                      clientes[0].ClienteApellido || ""
                    }`
                  : "SIN NOMBRE MINORISTA"}
            </button>
            <ClienteModal
              show={showClienteModal}
              onClose={() => setShowClienteModal(false)}
              clientes={clientes}
              onSelect={(cliente: Cliente) => {
                setClienteSeleccionado(cliente);
                setShowClienteModal(false);
              }}
              onCreateCliente={handleCreateCliente}
              currentUserId={user?.id}
            />
          </div>
        </div>
      </div>
      {/* Lado Derecho */}
      <div className="flex-[2] p-4">
        <div className="flex items-center mb-4 justify-between">
          <div className="flex items-center gap-4">
            <SearchButton
              searchTerm={busqueda}
              onSearch={setBusqueda}
              onSearchSubmit={handleSearchSubmit}
              placeholder="Buscar por nombre o código"
              hideButton={true}
              inputRef={searchInputRef}
            />
            {isDevolucion && (
              <div className="bg-red-100 border border-red-300 text-red-700 px-3 py-1 rounded-full text-sm font-medium">
                🔴 MODO DEVOLUCIÓN
              </div>
            )}
          </div>
          {user && (
            <div className="ml-6 font-semibold text-[#222] text-[16px] flex items-center gap-2">
              <span>
                {user.nombre + " "}
                <span style={{ color: "#888", fontWeight: 400 }}>
                  ({user.id})
                </span>
              </span>
              {localNombre && (
                <span className="text-red-600 font-medium">
                  | Local: {localNombre}
                </span>
              )}
              {cajaAperturada && (
                <span className="text-blue-600 font-medium">
                  | Caja: {cajaAperturada.CajaDescripcion}
                </span>
              )}
              <ActionButton
                label="Apertura/Cierre"
                onClick={() => navigate("/apertura-cierre-caja")}
                className="bg-blue-500 hover:bg-blue-700 text-white"
              />
              <ActionButton
                label="Pagos"
                onClick={() => setShowPagoModal(true)}
                className="bg-green-500 hover:bg-green-700 text-white"
              />
            </div>
          )}
        </div>
        {/* Nuevo contenedor con scroll solo para los productos */}
        <div
          className="flex flex-col"
          style={{ height: "calc(100vh - 120px)" }}
        >
          <div className="overflow-y-auto flex-1 mb-4">
            <div
              className="grid gap-4"
              style={{
                gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
              }}
            >
              {loading ? (
                <div className="col-span-full text-center py-8 text-gray-500">
                  Cargando productos...
                </div>
              ) : productos.length === 0 ? (
                <div className="col-span-full text-center py-8 text-gray-500">
                  No se encontraron productos
                </div>
              ) : (
                productos.map((p) => (
                  <ProductCard
                    key={p.ProductoId}
                    nombre={p.ProductoNombre}
                    precio={p.ProductoPrecioVenta}
                    precioMayorista={p.ProductoPrecioVentaMayorista}
                    clienteTipo={clienteSeleccionado?.ClienteTipo || "MI"}
                    imagen={resolveProductoImagen(p.ProductoId, p.HasImagen)}
                    stock={p.ProductoStock}
                    onAdd={() =>
                      agregarProducto({
                        id: p.ProductoId,
                        nombre: p.ProductoNombre,
                        precio: p.ProductoPrecioVenta,
                        precioMayorista: p.ProductoPrecioVentaMayorista,
                        imagen: resolveProductoImagen(p.ProductoId, p.HasImagen),
                        stock: p.ProductoStock,
                        precioUnitario: p.ProductoPrecioUnitario,
                        servicio: !!p.ProductoServicio,
                      })
                    }
                    precioUnitario={p.ProductoPrecioUnitario}
                    stockUnitario={p.ProductoStockUnitario}
                  />
                ))
              )}
            </div>
          </div>
          {/* Paginación */}
          {!loading && productos.length > 0 && pagination.totalPages > 1 && (
            <div className="bg-white rounded-lg shadow p-4">
              <Pagination
                currentPage={pagination.currentPage}
                totalPages={pagination.totalPages}
                onPageChange={setCurrentPage}
                itemsPerPage={pagination.itemsPerPage}
                onItemsPerPageChange={(newItemsPerPage) => {
                  setItemsPerPage(newItemsPerPage);
                  setCurrentPage(1);
                }}
              />
            </div>
          )}
        </div>
        <PagoModal
          show={showPagoModal}
          handleClose={() => setShowPagoModal(false)}
          cajaAperturada={cajaAperturada}
          usuario={user}
        />

        <InvoicePrintModal
          show={showInvoicePrintModal}
          onClose={() => setShowInvoicePrintModal(false)}
        />
      </div>
      <PaymentModal
        show={showModal}
        handleClose={() => setShowModal(false)}
        totalCost={total}
        totalRest={totalRest}
        setTotalRest={setTotalRest}
        efectivo={efectivo}
        setEfectivo={setEfectivo}
        setPrintTicket={setPrintTicket}
        printTicket={printTicket}
        banco={banco}
        setBanco={setBanco}
        bancoDebito={bancoDebito}
        setBancoDebito={setBancoDebito}
        bancoCredito={bancoCredito}
        setBancoCredito={setBancoCredito}
        cuentaCliente={cuentaCliente}
        setCuentaCliente={setCuentaCliente}
        sendRequest={sendRequest}
        voucher={voucher}
        setVoucher={setVoucher}
        ventaNroPOS={ventaNroPOS}
        setVentaNroPOS={setVentaNroPOS}
      />
    </div>
  );
}
