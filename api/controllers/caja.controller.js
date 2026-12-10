const Caja = require("../models/caja.model");
const { sendError, esClaveForaneaEnUso } = require("../utils/errors");
const db = require("../config/db");

exports.getAll = async (req, res) => {
  const limit = parseInt(req.query.limit) || 10;
  const page = parseInt(req.query.page) || 1;
  const offset = (page - 1) * limit;
  const sortBy = req.query.sortBy || "CajaId";
  const sortOrder = req.query.sortOrder || "ASC";
  try {
    const result = await Caja.getAllPaginated(limit, offset, sortBy, sortOrder);
    res.json({
      data: result.cajas,
      pagination: {
        totalItems: result.total,
        totalPages: Math.ceil(result.total / limit),
        currentPage: page,
        itemsPerPage: limit,
      },
    });
  } catch (error) {
    console.error(error);
    sendError(res, error, 500);
  }
};

exports.getById = async (req, res) => {
  try {
    const caja = await Caja.getById(req.params.id);
    if (!caja) {
      return res.status(404).json({ message: "Caja no encontrada" });
    }
    res.json(caja);
  } catch (error) {
    console.error(error);
    sendError(res, error, 500);
  }
};

exports.create = async (req, res) => {
  try {
    const caja = await Caja.create(req.body);
    res.status(201).json({ message: "Caja creada exitosamente", data: caja });
  } catch (error) {
    console.error(error);
    sendError(res, error, 400);
  }
};

exports.update = async (req, res) => {
  try {
    const caja = await Caja.update(req.params.id, req.body);
    if (!caja) {
      return res.status(404).json({ message: "Caja no encontrada" });
    }
    res.json({ message: "Caja actualizada exitosamente", data: caja });
  } catch (error) {
    console.error(error);
    sendError(res, error, 400);
  }
};

exports.delete = async (req, res) => {
  try {
    const success = await Caja.delete(req.params.id);
    if (!success) {
      return res.status(404).json({ message: "Caja no encontrada" });
    }
    res.json({ message: "Caja eliminada exitosamente" });
  } catch (error) {
    console.error(error);
    if (
      esClaveForaneaEnUso(error)
    ) {
      return res.status(400).json({
        message:
          "No se puede eliminar la caja porque tiene movimientos asociados.",
      });
    }
    sendError(res, error, 500);
  }
};

exports.searchCajas = async (req, res) => {
  try {
    const { q: searchTerm } = req.query;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;
    const sortBy = req.query.sortBy || "CajaId";
    const sortOrder = req.query.sortOrder || "ASC";

    if (!searchTerm || searchTerm.trim() === "") {
      return res
        .status(400)
        .json({ error: "El término de búsqueda no puede estar vacío" });
    }

    const result = await Caja.searchCajas(
      searchTerm,
      limit,
      offset,
      sortBy,
      sortOrder
    );

    res.json({
      data: result.cajas,
      pagination: {
        totalItems: result.total,
        totalPages: Math.ceil(result.total / limit),
        currentPage: page,
        itemsPerPage: limit,
      },
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error al buscar cajas" });
  }
};

exports.updateMonto = async (req, res) => {
  try {
    const id = req.params.id;
    const { CajaMonto } = req.body;
    if (typeof CajaMonto !== "number") {
      return res.status(400).json({ message: "Monto inválido" });
    }
    // db.query es la API de callback (no devuelve nada): con `await` el
    // SELECT quedaba undefined y respondía 500 aunque el UPDATE se hiciera.
    const sql = db.promise();
    await sql.query("UPDATE Caja SET CajaMonto = ? WHERE CajaId = ?", [CajaMonto, id]);
    const [filas] = await sql.query("SELECT * FROM Caja WHERE CajaId = ?", [id]);
    if (!filas.length) return res.status(404).json({ message: "Caja no encontrada" });
    res.json(filas[0]);
  } catch (error) {
    console.error(error);
    sendError(res, error, 500);
  }
};
