-- Phase 3 of the multi-unit redesign: codes are unique per business unit, and
-- integration events carry the unit whose endpoints receive them.
--
--  * skus.code, suppliers.code and the ERP keys (source, externalId) were unique
--    across the whole system; they become unique within a unit, so two units can
--    each keep their own SKU "RICE-25" or supplier "SUP-STPL".
--  * sku_barcodes gets a copy of its SKU's unit (kept in step by triggers) so a
--    physical EAN can belong to one SKU per unit.
--  * outbox_events gets the unit, filled from the warehouse when not given.

-- ── SKUs and suppliers ───────────────────────────────────────────────────────
DROP INDEX "skus_code_key";
DROP INDEX "skus_source_externalId_key";
CREATE UNIQUE INDEX "skus_businessUnitId_code_key" ON "skus"("businessUnitId", "code");
CREATE UNIQUE INDEX "skus_businessUnitId_source_externalId_key" ON "skus"("businessUnitId", "source", "externalId");
CREATE INDEX "skus_code_idx" ON "skus"("code");

DROP INDEX "suppliers_code_key";
DROP INDEX "suppliers_source_externalId_key";
CREATE UNIQUE INDEX "suppliers_businessUnitId_code_key" ON "suppliers"("businessUnitId", "code");
CREATE UNIQUE INDEX "suppliers_businessUnitId_source_externalId_key" ON "suppliers"("businessUnitId", "source", "externalId");
CREATE INDEX "suppliers_code_idx" ON "suppliers"("code");

-- ── barcodes ─────────────────────────────────────────────────────────────────
ALTER TABLE "sku_barcodes" ADD COLUMN "businessUnitId" UUID;
UPDATE "sku_barcodes" b SET "businessUnitId" = s."businessUnitId" FROM "skus" s WHERE s.id = b."skuId";
ALTER TABLE "sku_barcodes" ALTER COLUMN "businessUnitId" SET NOT NULL;
ALTER TABLE "sku_barcodes" ALTER COLUMN "businessUnitId" SET DEFAULT wms_default_business_unit_id();

DROP INDEX "sku_barcodes_barcode_key";
CREATE UNIQUE INDEX "sku_barcodes_businessUnitId_barcode_key" ON "sku_barcodes"("businessUnitId", "barcode");
CREATE INDEX "sku_barcodes_barcode_idx" ON "sku_barcodes"("barcode");
ALTER TABLE "sku_barcodes" ADD CONSTRAINT "sku_barcodes_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The unit of a barcode is always its SKU's: whatever the application sends is replaced.
CREATE OR REPLACE FUNCTION wms_barcode_unit() RETURNS trigger AS $$
BEGIN
  SELECT "businessUnitId" INTO NEW."businessUnitId" FROM "skus" WHERE id = NEW."skuId";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sku_barcodes_unit BEFORE INSERT OR UPDATE OF "skuId", "businessUnitId" ON "sku_barcodes"
  FOR EACH ROW EXECUTE FUNCTION wms_barcode_unit();

-- A SKU moved to another unit takes its barcodes along (a clash there fails the move).
CREATE OR REPLACE FUNCTION wms_sku_barcodes_follow() RETURNS trigger AS $$
BEGIN
  UPDATE "sku_barcodes" SET "businessUnitId" = NEW."businessUnitId" WHERE "skuId" = NEW.id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER skus_barcodes_follow AFTER UPDATE OF "businessUnitId" ON "skus"
  FOR EACH ROW WHEN (OLD."businessUnitId" IS DISTINCT FROM NEW."businessUnitId") EXECUTE FUNCTION wms_sku_barcodes_follow();

-- ── outbox events ────────────────────────────────────────────────────────────
ALTER TABLE "outbox_events" ADD COLUMN "businessUnitId" UUID;
UPDATE "outbox_events" e SET "businessUnitId" = COALESCE((SELECT w."businessUnitId" FROM "warehouses" w WHERE w.id = e."warehouseId"), wms_default_business_unit_id());
CREATE INDEX "outbox_events_businessUnitId_idx" ON "outbox_events"("businessUnitId");

CREATE OR REPLACE FUNCTION wms_outbox_unit() RETURNS trigger AS $$
BEGIN
  IF NEW."businessUnitId" IS NULL THEN
    NEW."businessUnitId" := COALESCE((SELECT "businessUnitId" FROM "warehouses" WHERE id = NEW."warehouseId"), wms_default_business_unit_id());
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER outbox_events_unit BEFORE INSERT ON "outbox_events"
  FOR EACH ROW EXECUTE FUNCTION wms_outbox_unit();
