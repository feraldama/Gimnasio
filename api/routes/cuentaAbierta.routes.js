// Cuentas abiertas (menú CUENTASABIERTAS, migración 032).
const express = require("express");
const router = express.Router();
const ctrl = require("../controllers/cuentaAbierta.controller");
const authMiddleware = require("../middlewares/auth");
const requirePerm = require("../middlewares/permission");

router.use(authMiddleware);

router.get("/", requirePerm("CUENTASABIERTAS", "leer"), ctrl.listar);
// Antes de "/:id", que si no la tomaría como un id.
router.get("/frecuentes", requirePerm("CUENTASABIERTAS", "leer"), ctrl.frecuentes);
router.get("/turnos", requirePerm("CUENTASABIERTAS", "leer"), ctrl.turnos);
router.get("/:id", requirePerm("CUENTASABIERTAS", "leer"), ctrl.obtener);
router.post("/", requirePerm("CUENTASABIERTAS", "crear"), ctrl.crear);
router.put("/:id", requirePerm("CUENTASABIERTAS", "editar"), ctrl.actualizar);
router.post("/:id/items", requirePerm("CUENTASABIERTAS", "crear"), ctrl.agregarItem);
router.delete("/:id/items/:itemId", requirePerm("CUENTASABIERTAS", "editar"), ctrl.quitarItem);
router.post("/:id/anular", requirePerm("CUENTASABIERTAS", "eliminar"), ctrl.anular);

module.exports = router;
