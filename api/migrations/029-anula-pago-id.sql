-- Migracion 029: marca estructurada para el egreso que anula un pago viejo.
--
-- Aplicar con: node api/scripts/migrate.js
--
-- Un pago sin movimiento de caja vinculado (datos viejos) se anula con un
-- egreso en la caja abierta de quien anula (pago.controller.delete). Ese
-- egreso usa el grupo del MEDIO del pago, que del lado de los egresos es otra
-- categoría (6 = TALLER, ...). Hasta ahora el Tablero y Control de caja lo
-- reconocían sólo por el texto del detalle ("Anul. pago #<id> ..."): si
-- alguien editaba ese detalle, la anulación volvía a contar como gasto.
--
-- anulapagoid  Id del pago que ese egreso anula. El pago ya no existe (se
--              borra al anularlo), por eso no hay clave foránea. No se usa
--              PagoId: con él el pago tomaría la hora de este movimiento en
--              los reportes por día de trabajo (sqlDiaOperativoPago).
--
-- Completa los egresos existentes a partir del detalle. Idempotente.

BEGIN;

ALTER TABLE registrodiariocaja ADD COLUMN IF NOT EXISTS anulapagoid integer;

-- Sin distinguir mayúsculas (como la regla anterior en Control de caja) y
-- con hasta 9 dígitos, para que un detalle tipeado a mano no haga fallar la
-- conversión a integer.
UPDATE registrodiariocaja
   SET anulapagoid = substring(registrodiariocajadetalle FROM '(?i)^Anul\. pago #([0-9]{1,9})(?![0-9])')::integer
 WHERE anulapagoid IS NULL
   AND tipogastoid = 1
   AND registrodiariocajadetalle ~* '^Anul\. pago #[0-9]{1,9}([^0-9]|$)';

COMMIT;
