const express = require("express");
const router = express.Router();
const ctrl = require("../controllers/correccion.controller");
const authMiddleware = require("../middlewares/auth");
const requirePerm = require("../middlewares/permission");
const { requireAnyPerm } = require("../middlewares/permission");

router.use(authMiddleware);

// Lectura: cualquier flag de CORRECCIONCAJA. Qué turnos ve cada uno lo decide
// el controlador (cajero: los propios; supervisor: todos).
const LEER = requirePerm("CORRECCIONCAJA", ["leer", "editar", "eliminar"]);
// Escritura: "editar" (turno propio abierto) o "eliminar" (supervisor). El
// controlador evalúa cuál aplica según el turno del movimiento.
const CORREGIR = requirePerm("CORRECCIONCAJA", ["editar", "eliminar"]);

router.get("/turnos", LEER, ctrl.getTurnos);
// Ticket de cierre: también desde el reporte "Cierre de caja por rango"
// (REPORTES). El controlador limita al cajero a sus propios turnos.
router.get(
  "/turno/:aperturaId/ticket",
  requireAnyPerm(["CORRECCIONCAJA", "REPORTES"], ["leer", "editar", "eliminar"]),
  ctrl.getTicket
);
router.get("/turno/:aperturaId", LEER, ctrl.getTurno);
router.post("/movimiento/:id/medio", CORREGIR, ctrl.cambiarMedio);
router.post("/venta/:id/anular", CORREGIR, ctrl.anularVenta);
router.post("/pago/:id/anular", CORREGIR, ctrl.anularCobro);
router.post("/movimiento/:id/eliminar", CORREGIR, ctrl.eliminarMovimiento);
router.post("/turno/:aperturaId/venta", CORREGIR, ctrl.cargarVenta);
router.post("/turno/:aperturaId/egreso", CORREGIR, ctrl.cargarEgreso);
router.post("/turno/:aperturaId/declarado", CORREGIR, ctrl.corregirDeclarado);
// Turno de un día en que no se abrió la caja (el controlador exige supervisor).
router.post("/turno-pasado", CORREGIR, ctrl.crearTurnoPasado);

module.exports = router;
