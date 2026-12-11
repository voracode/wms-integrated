-- DropIndex
DROP INDEX "integration_sync_states_system_resource_key";

-- AlterTable
ALTER TABLE "integration_sync_states" ADD COLUMN     "businessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id();

-- AlterTable
ALTER TABLE "stock_transfers" ADD COLUMN     "requestedByReceiver" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "sku_unit_links" (
    "id" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "linkedSkuId" UUID NOT NULL,
    "linkedBusinessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id(),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sku_unit_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sku_unit_links_linkedSkuId_idx" ON "sku_unit_links"("linkedSkuId");

-- CreateIndex
CREATE UNIQUE INDEX "sku_unit_links_skuId_linkedBusinessUnitId_key" ON "sku_unit_links"("skuId", "linkedBusinessUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_sync_states_businessUnitId_system_resource_key" ON "integration_sync_states"("businessUnitId", "system", "resource");

-- AddForeignKey
ALTER TABLE "integration_sync_states" ADD CONSTRAINT "integration_sync_states_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_unit_links" ADD CONSTRAINT "sku_unit_links_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_unit_links" ADD CONSTRAINT "sku_unit_links_linkedSkuId_fkey" FOREIGN KEY ("linkedSkuId") REFERENCES "skus"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── SKU links between units ──────────────────────────────────────────────────────────────────────────────────
-- The linked SKU's unit is read from the SKU; a link joins two DIFFERENT units.
CREATE OR REPLACE FUNCTION wms_sku_unit_link() RETURNS trigger AS $$
DECLARE
  own_unit UUID;
BEGIN
  SELECT "businessUnitId" INTO own_unit FROM "skus" WHERE "id" = NEW."skuId";
  SELECT "businessUnitId" INTO NEW."linkedBusinessUnitId" FROM "skus" WHERE "id" = NEW."linkedSkuId";
  IF own_unit = NEW."linkedBusinessUnitId" THEN
    RAISE EXCEPTION 'wms_unit: a SKU link joins SKUs of two different business units' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sku_unit_links_unit BEFORE INSERT OR UPDATE OF "skuId", "linkedSkuId", "linkedBusinessUnitId" ON "sku_unit_links"
  FOR EACH ROW EXECUTE FUNCTION wms_sku_unit_link();

-- A SKU that moves to another unit is a different article for that unit: its links no longer hold.
CREATE OR REPLACE FUNCTION wms_sku_links_drop_on_move() RETURNS trigger AS $$
BEGIN
  IF NEW."businessUnitId" IS DISTINCT FROM OLD."businessUnitId" THEN
    DELETE FROM "sku_unit_links" WHERE "skuId" = NEW."id" OR "linkedSkuId" = NEW."id";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER skus_unit_links_follow AFTER UPDATE OF "businessUnitId" ON "skus"
  FOR EACH ROW EXECUTE FUNCTION wms_sku_links_drop_on_move();