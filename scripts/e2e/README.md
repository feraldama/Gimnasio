# E2E en el navegador

Pruebas de punta a punta con Playwright contra la app corriendo en local. No
son parte de `pnpm test`: necesitan base, API, front y un navegador.

## cuentas-abiertas.js

Recorre Cuentas abiertas y el cobro en el POS con el usuario real `vendedor`
(perfil VENDEDOR, local 1, caja 3). Los flujos están listados al principio del
script. Al terminar deja la base como estaba: borra sus ventas, movimientos de
caja y cuentas `E2E ...`, y restituye el stock y el monto de la caja.

**Correrlo sólo contra una copia local de producción, nunca contra la base de
producción.** Como las dos bases se llaman igual, el script no arranca si no
se le pasa `E2E_BASE_DE_PRUEBA=1` y si el `DB_HOST` de `api/.env` no es local
(`localhost`, `127.0.0.1` o `::1`).

1. Base: la de `api/.env` tiene que ser una copia de producción (necesita el
   usuario `vendedor`, la caja 3 y los productos 1 CANCHA, 7 MUNICH ORIGINAL 3/4
   y 78 GRIP X UNID).
2. API y front en puertos de prueba (el 3007 puede estar ocupado por otro
   proyecto; no cortar procesos por puerto):

   ```bash
   cd api && PORT=3017 node index.js
   cd client && VITE_API_URL=http://localhost:3017/api node node_modules/vite/bin/vite.js --port 3006 --strictPort
   ```

3. Playwright no es dependencia del repo. Instalarlo aparte (por ejemplo, en
   una carpeta fuera del repo con `npm i playwright && npx playwright install chromium`)
   y apuntar `NODE_PATH` a su `node_modules`:

   ```bash
   E2E_BASE_DE_PRUEBA=1 NODE_PATH=/ruta/a/node_modules node scripts/e2e/cuentas-abiertas.js api /ruta/capturas
   ```

   Variables opcionales: `E2E_FRONT` (default `http://localhost:3006`) y
   `E2E_CHROMIUM` (ruta a un Chromium propio).

Sale con código 0 si todos los chequeos dan `OK`; las capturas quedan en la
carpeta indicada (sin carpeta, en la temporal del sistema: `e2e-cuentas-abiertas`).
