// Alta y edición de clientes: sexo y fecha de nacimiento se guardan y se
// validan. Antes el alta descartaba la fecha (quedaba 1900-01-01) y la
// edición no tocaba ninguno de los dos: el reporte "Perfil de los socios"
// listaba datos a corregir que no se podían corregir desde el sistema.
//
// Requiere base. Se saltea salvo que se corra con RUN_DB_TESTS=1:
//   RUN_DB_TESTS=1 node --test test/integration/*.test.js
//
// Apuntar DB_NAME a una copia, no a la base de producción del gimnasio.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const HABILITADO = process.env.RUN_DB_TESTS === "1";

describe(
  "sexo y fecha de nacimiento en alta y edición de clientes",
  { skip: HABILITADO ? false : "definir RUN_DB_TESTS=1 para correr con base" },
  () => {
    let db, ctrl;
    const creados = [];

    const q = (sql, params) =>
      new Promise((res, rej) =>
        db.query(sql, params || [], (e, r) => (e ? rej(e) : res(r)))
      );

    // Llama al controlador como lo haría Express: { status, body }.
    const llamar = (fn, req) =>
      new Promise((resolve, reject) => {
        let status = 200;
        const res = {
          status(c) {
            status = c;
            return res;
          },
          json: (body) => resolve({ status, body }),
        };
        Promise.resolve(fn(req, res)).catch(reject);
      });

    const crear = async (extra) => {
      const r = await llamar(ctrl.createCliente, {
        body: { ClienteNombre: "TEST-DATOS SOCIO", ClienteTipo: "MI", ...extra },
      });
      if (r.status === 201) creados.push(r.body.data.ClienteId);
      return r;
    };
    const editar = (id, extra) =>
      llamar(ctrl.updateCliente, {
        params: { id: String(id) },
        body: { ClienteNombre: "TEST-DATOS SOCIO", ...extra },
      });
    const guardado = async (id) => {
      const [c] = await q(
        "SELECT ClienteSexo, ClienteFechaNacimiento, ClienteTelefono FROM clientes WHERE ClienteId = ?",
        [id]
      );
      return {
        sexo: c.ClienteSexo,
        nacimiento: String(c.ClienteFechaNacimiento).slice(0, 10),
        telefono: c.ClienteTelefono,
      };
    };

    before(() => {
      db = require("../../config/db");
      ctrl = require("../../controllers/cliente.controller");
    });

    after(async () => {
      if (!db) return;
      try {
        for (const id of creados) await q("DELETE FROM clientes WHERE ClienteId = ?", [id]);
      } finally {
        await db.end();
      }
    });

    test("el alta guarda sexo y fecha de nacimiento", async () => {
      const r = await crear({ ClienteSexo: "F", ClienteFechaNacimiento: "1990-05-17" });
      assert.equal(r.status, 201);
      assert.deepEqual(await guardado(r.body.data.ClienteId), {
        sexo: "f",
        nacimiento: "1990-05-17",
        telefono: "",
      });
    });

    test("el alta sin esos datos sigue andando (cliente de cancha o cantina)", async () => {
      const r = await crear({});
      assert.equal(r.status, 201);
      const g = await guardado(r.body.data.ClienteId);
      assert.equal(g.sexo, "");
      assert.equal(g.nacimiento, "1900-01-01");
    });

    test("el alta con fecha imposible responde 400 y no crea nada", async () => {
      // Nombre propio de este test: otros archivos crean clientes en paralelo,
      // así que contar el total de la tabla no sirve.
      const nombre = `TEST-DATOS RECHAZADO ${process.pid}-${Date.now()}`;
      const r = await crear({
        ClienteNombre: nombre,
        ClienteSexo: "M",
        ClienteFechaNacimiento: "2026-01-12",
      });
      assert.equal(r.status, 400);
      assert.equal(
        r.body.message,
        "La fecha de nacimiento no es válida: la edad tiene que estar entre 10 y 100 años."
      );
      const creados = await q("SELECT COUNT(*)::int AS n FROM clientes WHERE ClienteNombre = ?", [nombre]);
      assert.equal(creados[0].n, 0);
    });

    test("la edición corrige sexo y fecha", async () => {
      const { body } = await crear({});
      const id = body.data.ClienteId;
      const r = await editar(id, { ClienteSexo: "m", ClienteFechaNacimiento: "1985-03-01" });
      assert.equal(r.status, 200);
      assert.deepEqual(await guardado(id), {
        sexo: "m",
        nacimiento: "1985-03-01",
        telefono: "",
      });
    });

    test("la edición con sexo inválido responde 400 y no cambia nada", async () => {
      const { body } = await crear({ ClienteSexo: "F", ClienteFechaNacimiento: "1990-05-17" });
      const id = body.data.ClienteId;
      const r = await editar(id, { ClienteSexo: "X", ClienteTelefono: "0981" });
      assert.equal(r.status, 400);
      assert.equal(r.body.message, "El sexo tiene que ser F (femenino) o M (masculino).");
      assert.deepEqual(await guardado(id), {
        sexo: "f",
        nacimiento: "1990-05-17",
        telefono: "",
      });
    });

    test("vaciar la fecha la deja sin fecha (1900-01-01)", async () => {
      const { body } = await crear({ ClienteFechaNacimiento: "1990-05-17" });
      const id = body.data.ClienteId;
      await editar(id, { ClienteFechaNacimiento: "" });
      assert.equal((await guardado(id)).nacimiento, "1900-01-01");
    });

    test("la pantalla Clientes reenvía la fecha vieja inválida sin tocarla: se guarda igual", async () => {
      // Como si viniera del import: fecha de carga en lugar de nacimiento.
      const { body } = await crear({});
      const id = body.data.ClienteId;
      await q("UPDATE clientes SET ClienteFechaNacimiento = '2026-01-12' WHERE ClienteId = ?", [id]);
      const r = await editar(id, {
        ClienteSexo: "",
        ClienteFechaNacimiento: "2026-01-12",
        ClienteTelefono: "0982222222",
      });
      assert.equal(r.status, 200);
      assert.deepEqual(await guardado(id), {
        sexo: "",
        nacimiento: "2026-01-12",
        telefono: "0982222222",
      });
    });

    test("reenviar 1900-01-01 (sin fecha) no es un error", async () => {
      const { body } = await crear({});
      const r = await editar(body.data.ClienteId, {
        ClienteFechaNacimiento: "1900-01-01",
        ClienteTelefono: "0983",
      });
      assert.equal(r.status, 200);
    });

    test("una edición que no manda esos campos no los toca", async () => {
      const { body } = await crear({ ClienteSexo: "F", ClienteFechaNacimiento: "1990-05-17" });
      const id = body.data.ClienteId;
      const r = await editar(id, { ClienteTelefono: "0981111111" });
      assert.equal(r.status, 200);
      assert.deepEqual(await guardado(id), {
        sexo: "f",
        nacimiento: "1990-05-17",
        telefono: "0981111111",
      });
    });
  }
);
