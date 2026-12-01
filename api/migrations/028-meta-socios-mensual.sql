-- Migracion 028: meta mensual de socios para el reporte "Meta de socios del
-- mes" (Reportes Gráficos).
--
-- Aplicar con: node api/scripts/migrate.js
--
-- Pedido del cliente: "La meta es 200 personas. Semanalmente quieren ver
-- cuántos son de los 200, y si a fin de mes llegamos o no". Cuenta personas
-- distintas que pagaron en el mes (socios nuevos y renovaciones), ver
-- api/utils/metaSocios.js.
--
-- 0 = sin meta definida. Si la clave no existe el backend usa 200.
--
-- Idempotente.

BEGIN;

INSERT INTO configuracion (configclave, configvalor, configdescripcion, configtipo)
VALUES
  ('META_SOCIOS_MENSUAL', '200',
   'Meta de personas distintas que pagan en el mes (socios nuevos y renovaciones). 0 = sin meta.',
   'NUMERO')
ON CONFLICT (configclave) DO NOTHING;

COMMIT;
