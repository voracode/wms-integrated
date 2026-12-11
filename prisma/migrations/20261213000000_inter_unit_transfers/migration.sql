-- CreateEnum
CREATE TYPE "TransferKind" AS ENUM ('INTERNAL', 'INTER_UNIT');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JournalType" ADD VALUE 'INTER_UNIT_SALE';
ALTER TYPE "JournalType" ADD VALUE 'INTER_UNIT_PURCHASE';

-- AlterTable
ALTER TABLE "journal_entries" ADD COLUMN     "businessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id();

-- AlterTable
ALTER TABLE "stock_transfer_lines" ADD COLUMN     "lineValue" DECIMAL(18,2),
ADD COLUMN     "toBatchId" UUID,
ADD COLUMN     "toSkuId" UUID,
ADD COLUMN     "unitPrice" DECIMAL(18,4);

-- AlterTable
ALTER TABLE "stock_transfers" ADD COLUMN     "fromBusinessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id(),
ADD COLUMN     "kind" "TransferKind" NOT NULL DEFAULT 'INTERNAL',
ADD COLUMN     "markupPercent" DECIMAL(7,3) NOT NULL DEFAULT 0,
ADD COLUMN     "toBusinessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id();

-- CreateIndex
CREATE INDEX "journal_entries_businessUnitId_entryDate_idx" ON "journal_entries"("businessUnitId", "entryDate");

-- CreateIndex
CREATE INDEX "stock_transfers_kind_fromBusinessUnitId_toBusinessUnitId_idx" ON "stock_transfers"("kind", "fromBusinessUnitId", "toBusinessUnitId");

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_fromBusinessUnitId_fkey" FOREIGN KEY ("fromBusinessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_toBusinessUnitId_fkey" FOREIGN KEY ("toBusinessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_toSkuId_fkey" FOREIGN KEY ("toSkuId") REFERENCES "skus"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_toBatchId_fkey" FOREIGN KEY ("toBatchId") REFERENCES "batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Backfill ─────────────────────────────────────────────────────────────────────────────────────────────────
UPDATE "journal_entries" j SET "businessUnitId" = w."businessUnitId" FROM "warehouses" w WHERE w."id" = j."warehouseId";
UPDATE "stock_transfers" t SET "fromBusinessUnitId" = f."businessUnitId", "toBusinessUnitId" = d."businessUnitId"
  FROM "warehouses" f, "warehouses" d WHERE f."id" = t."fromWarehouseId" AND d."id" = t."toWarehouseId";

-- ── Transfers: the units come from the warehouses; INTERNAL stays inside one unit, INTER_UNIT crosses ──────────
-- (replaces the phase 1 rule that every transfer stays inside one unit)
DROP TRIGGER IF EXISTS stock_transfers_same_unit ON "stock_transfers";

CREATE OR REPLACE FUNCTION wms_transfer_units() RETURNS trigger AS $$
BEGIN
  SELECT "businessUnitId" INTO NEW."fromBusinessUnitId" FROM "warehouses" WHERE "id" = NEW."fromWarehouseId";
  SELECT "businessUnitId" INTO NEW."toBusinessUnitId" FROM "warehouses" WHERE "id" = NEW."toWarehouseId";
  IF NEW."kind" = 'INTERNAL' AND NEW."fromBusinessUnitId" <> NEW."toBusinessUnitId" THEN
    RAISE EXCEPTION 'wms_unit: an internal transfer stays inside one business unit' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."kind" = 'INTER_UNIT' AND NEW."fromBusinessUnitId" = NEW."toBusinessUnitId" THEN
    RAISE EXCEPTION 'wms_unit: an inter-unit transfer goes to another business unit' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_transfers_units BEFORE INSERT OR UPDATE OF "fromWarehouseId", "toWarehouseId", "kind", "fromBusinessUnitId", "toBusinessUnitId" ON "stock_transfers"
  FOR EACH ROW EXECUTE FUNCTION wms_transfer_units();

-- An inter-unit line enters the receiving unit as that unit's SKU, and its lot is a lot of that SKU.
CREATE OR REPLACE FUNCTION wms_transfer_line_target() RETURNS trigger AS $$
DECLARE
  target_unit UUID;
  sku_unit UUID;
BEGIN
  IF NEW."toSkuId" IS NOT NULL THEN
    SELECT "toBusinessUnitId" INTO target_unit FROM "stock_transfers" WHERE "id" = NEW."transferId";
    SELECT "businessUnitId" INTO sku_unit FROM "skus" WHERE "id" = NEW."toSkuId";
    IF sku_unit IS DISTINCT FROM target_unit THEN
      RAISE EXCEPTION 'wms_unit: the receiving SKU belongs to another business unit' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."toBatchId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "batches" WHERE "id" = NEW."toBatchId" AND "skuId" = NEW."toSkuId") THEN
    RAISE EXCEPTION 'wms_unit: the receiving lot is not a lot of the receiving SKU' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_transfer_lines_target BEFORE INSERT OR UPDATE OF "toSkuId", "toBatchId" ON "stock_transfer_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_transfer_line_target();

-- ── Journals belong to the books of the warehouse's unit ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION wms_journal_unit() RETURNS trigger AS $$
BEGIN
  SELECT "businessUnitId" INTO NEW."businessUnitId" FROM "warehouses" WHERE "id" = NEW."warehouseId";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER journal_entries_unit BEFORE INSERT OR UPDATE OF "warehouseId", "businessUnitId" ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION wms_journal_unit();