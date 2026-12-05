-- Phase 5 review: a serial number may be in only one carton PER ORDER LINE. A unit that is sold, returned,
-- restocked and sold again legitimately appears in two cartons (of two different sales), so the old global rule
-- would have blocked the second sale at the packing station.
DROP INDEX IF EXISTS "package_items_serial_once";
CREATE UNIQUE INDEX "package_items_serial_once_per_line" ON "package_items"("serialNumberId", "salesOrderLineId") WHERE "serialNumberId" IS NOT NULL;
