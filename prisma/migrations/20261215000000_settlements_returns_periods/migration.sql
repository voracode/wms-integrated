-- CreateEnum
CREATE TYPE "ClaimStatus" AS ENUM ('OPEN', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SettlementKind" AS ENUM ('PAYMENT', 'NETTING');

-- AlterEnum
ALTER TYPE "IntegrationSystem" ADD VALUE 'ECOMMERCE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JournalType" ADD VALUE 'INTER_UNIT_RETURN';
ALTER TYPE "JournalType" ADD VALUE 'INTER_UNIT_CLAIM';
ALTER TYPE "JournalType" ADD VALUE 'INTER_UNIT_SETTLEMENT';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ReferenceType" ADD VALUE 'TRANSFER_CLAIM';
ALTER TYPE "ReferenceType" ADD VALUE 'INTER_UNIT_SETTLEMENT';

-- DropForeignKey
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_warehouseId_fkey";

-- AlterTable
ALTER TABLE "journal_entries" ADD COLUMN     "channelCode" TEXT,
ADD COLUMN     "counterpartyUnitId" UUID,
ADD COLUMN     "externalOrderId" TEXT,
ADD COLUMN     "orderNumber" TEXT,
ALTER COLUMN "warehouseId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "stock_transfer_lines" ADD COLUMN     "qtyMissing" DECIMAL(14,3) NOT NULL DEFAULT 0,
ADD COLUMN     "returnOfLineId" UUID,
ADD COLUMN     "stockStatus" "StockStatus" NOT NULL DEFAULT 'AVAILABLE';

-- AlterTable
ALTER TABLE "stock_transfers" ADD COLUMN     "returnOfId" UUID;

-- CreateTable
CREATE TABLE "transfer_claims" (
    "id" UUID NOT NULL,
    "claimNumber" TEXT NOT NULL,
    "transferId" UUID NOT NULL,
    "status" "ClaimStatus" NOT NULL DEFAULT 'OPEN',
    "value" DECIMAL(18,2) NOT NULL,
    "notes" TEXT,
    "decisionNotes" TEXT,
    "raisedById" UUID,
    "decidedById" UUID,
    "raisedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "transfer_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfer_claim_lines" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "transferLineId" UUID NOT NULL,
    "qty" DECIMAL(14,3) NOT NULL,
    "value" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "transfer_claim_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inter_unit_settlements" (
    "id" UUID NOT NULL,
    "settlementNumber" TEXT NOT NULL,
    "kind" "SettlementKind" NOT NULL,
    "payerUnitId" UUID NOT NULL,
    "payeeUnitId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "settledOn" DATE NOT NULL,
    "reference" TEXT,
    "notes" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inter_unit_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_period_closes" (
    "id" UUID NOT NULL,
    "businessUnitId" UUID NOT NULL,
    "periodEnd" DATE NOT NULL,
    "stockValue" DECIMAL(18,2) NOT NULL,
    "notes" TEXT,
    "closedById" UUID,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_period_closes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transfer_claims_claimNumber_key" ON "transfer_claims"("claimNumber");

-- CreateIndex
CREATE INDEX "transfer_claims_transferId_idx" ON "transfer_claims"("transferId");

-- CreateIndex
CREATE INDEX "transfer_claims_status_idx" ON "transfer_claims"("status");

-- CreateIndex
CREATE UNIQUE INDEX "transfer_claim_lines_claimId_transferLineId_key" ON "transfer_claim_lines"("claimId", "transferLineId");

-- CreateIndex
CREATE UNIQUE INDEX "inter_unit_settlements_settlementNumber_key" ON "inter_unit_settlements"("settlementNumber");

-- CreateIndex
CREATE INDEX "inter_unit_settlements_payerUnitId_payeeUnitId_idx" ON "inter_unit_settlements"("payerUnitId", "payeeUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_period_closes_businessUnitId_periodEnd_key" ON "accounting_period_closes"("businessUnitId", "periodEnd");

-- CreateIndex
CREATE INDEX "journal_entries_businessUnitId_counterpartyUnitId_idx" ON "journal_entries"("businessUnitId", "counterpartyUnitId");

-- CreateIndex
CREATE INDEX "stock_transfers_returnOfId_idx" ON "stock_transfers"("returnOfId");

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_returnOfId_fkey" FOREIGN KEY ("returnOfId") REFERENCES "stock_transfers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_returnOfLineId_fkey" FOREIGN KEY ("returnOfLineId") REFERENCES "stock_transfer_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_counterpartyUnitId_fkey" FOREIGN KEY ("counterpartyUnitId") REFERENCES "business_units"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_claims" ADD CONSTRAINT "transfer_claims_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "stock_transfers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_claims" ADD CONSTRAINT "transfer_claims_raisedById_fkey" FOREIGN KEY ("raisedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_claims" ADD CONSTRAINT "transfer_claims_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_claim_lines" ADD CONSTRAINT "transfer_claim_lines_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "transfer_claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_claim_lines" ADD CONSTRAINT "transfer_claim_lines_transferLineId_fkey" FOREIGN KEY ("transferLineId") REFERENCES "stock_transfer_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inter_unit_settlements" ADD CONSTRAINT "inter_unit_settlements_payerUnitId_fkey" FOREIGN KEY ("payerUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inter_unit_settlements" ADD CONSTRAINT "inter_unit_settlements_payeeUnitId_fkey" FOREIGN KEY ("payeeUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inter_unit_settlements" ADD CONSTRAINT "inter_unit_settlements_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_period_closes" ADD CONSTRAINT "accounting_period_closes_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_period_closes" ADD CONSTRAINT "accounting_period_closes_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════
-- Hand-written guards and backfill
-- ════════════════════════════════════════════════════════════════════════════════════════════════════════════

-- ── Journals: a warehouse entry takes the warehouse's unit; only a settlement may stand without a warehouse ──
CREATE OR REPLACE FUNCTION wms_journal_unit() RETURNS trigger AS $$
BEGIN
  -- A new entry takes its warehouse's unit. An existing one keeps the unit it was booked in (warehouses can move to
  -- another unit later, and history stays as it happened) unless its warehouse itself is changed.
  IF TG_OP = 'UPDATE' AND NEW."warehouseId" IS NOT DISTINCT FROM OLD."warehouseId" THEN
    NEW."businessUnitId" := OLD."businessUnitId";
  ELSIF NEW."warehouseId" IS NOT NULL THEN
    SELECT "businessUnitId" INTO NEW."businessUnitId" FROM "warehouses" WHERE "id" = NEW."warehouseId";
  END IF;
  IF NEW."counterpartyUnitId" IS NOT NULL AND NEW."counterpartyUnitId" = NEW."businessUnitId" THEN
    RAISE EXCEPTION 'A journal entry cannot have its own unit as counterparty' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS journal_entries_unit ON "journal_entries";
CREATE TRIGGER journal_entries_unit BEFORE INSERT OR UPDATE OF "warehouseId", "businessUnitId", "counterpartyUnitId" ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION wms_journal_unit();

ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_warehouse_or_settlement"
  CHECK ("warehouseId" IS NOT NULL OR "type"::text = 'INTER_UNIT_SETTLEMENT');

-- ── Closed periods: nothing may be booked into a unit's closed month ────────────────────────────────────────
-- Named after journal_entries_unit so it fires after the unit is filled in (BEFORE triggers fire by name).
CREATE OR REPLACE FUNCTION wms_journal_period_lock() RETURNS trigger AS $$
DECLARE
  closed_through DATE;
BEGIN
  SELECT max("periodEnd") INTO closed_through FROM "accounting_period_closes" WHERE "businessUnitId" = NEW."businessUnitId";
  IF closed_through IS NOT NULL AND NEW."entryDate" <= closed_through THEN
    RAISE EXCEPTION 'The books of this unit are closed through %', closed_through USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER journal_entries_unit_period_lock BEFORE INSERT OR UPDATE OF "entryDate", "businessUnitId", "warehouseId" ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION wms_journal_period_lock();

ALTER TABLE "accounting_period_closes" ADD CONSTRAINT "accounting_period_closes_month_end"
  CHECK ("periodEnd" = (date_trunc('month', "periodEnd") + interval '1 month - 1 day')::date);

-- ── Settlements ─────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "inter_unit_settlements" ADD CONSTRAINT "inter_unit_settlements_two_units" CHECK ("payerUnitId" <> "payeeUnitId");
ALTER TABLE "inter_unit_settlements" ADD CONSTRAINT "inter_unit_settlements_positive" CHECK ("amount" > 0);
ALTER TABLE "transfer_claims" ADD CONSTRAINT "transfer_claims_positive" CHECK ("value" >= 0);
ALTER TABLE "transfer_claim_lines" ADD CONSTRAINT "transfer_claim_lines_positive" CHECK ("qty" > 0 AND "value" >= 0);
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_missing_fits"
  CHECK ("qtyMissing" >= 0 AND "qtyReceived" + "qtyMissing" <= "qtyShipped");

-- ── A claim line belongs to a line of the claim's transfer ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION wms_claim_line_transfer() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "transfer_claims" c JOIN "stock_transfer_lines" l ON l."transferId" = c."transferId"
     WHERE c."id" = NEW."claimId" AND l."id" = NEW."transferLineId"
  ) THEN
    RAISE EXCEPTION 'Claim line must belong to the claimed transfer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER transfer_claim_lines_transfer BEFORE INSERT OR UPDATE ON "transfer_claim_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_claim_line_transfer();

-- ── A return goes back the way the goods came: inter-unit, from the buyer to the seller ─────────────────────
CREATE OR REPLACE FUNCTION wms_transfer_return() RETURNS trigger AS $$
DECLARE
  original RECORD;
BEGIN
  IF NEW."returnOfId" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT "kind", "fromWarehouseId", "toWarehouseId", "returnOfId" INTO original FROM "stock_transfers" WHERE "id" = NEW."returnOfId";
  IF original."kind" <> 'INTER_UNIT' OR original."returnOfId" IS NOT NULL OR NEW."kind" <> 'INTER_UNIT'
     OR NEW."fromWarehouseId" <> original."toWarehouseId" OR NEW."toWarehouseId" <> original."fromWarehouseId" THEN
    RAISE EXCEPTION 'A return must reverse an inter-unit transfer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_transfers_return BEFORE INSERT OR UPDATE OF "returnOfId", "kind", "fromWarehouseId", "toWarehouseId" ON "stock_transfers"
  FOR EACH ROW EXECUTE FUNCTION wms_transfer_return();

-- ── Backfill: counterparties of the inter-unit journals, channel and order of the COGS journals ─────────────
UPDATE "journal_entries" j SET "counterpartyUnitId" = t."toBusinessUnitId"
  FROM "stock_transfers" t WHERE j."type" = 'INTER_UNIT_SALE' AND t."id" = j."referenceId";
UPDATE "journal_entries" j SET "counterpartyUnitId" = t."fromBusinessUnitId"
  FROM "stock_transfers" t WHERE j."type" = 'INTER_UNIT_PURCHASE' AND t."id" = j."referenceId";

UPDATE "journal_entries" j SET "channelCode" = c."code", "orderNumber" = o."orderNumber", "externalOrderId" = o."externalOrderId"
  FROM "shipments" s JOIN "sales_orders" o ON o."id" = s."salesOrderId" JOIN "sales_channels" c ON c."id" = o."salesChannelId"
 WHERE j."type" = 'COGS' AND j."referenceType" = 'SHIPMENT' AND s."id" = j."referenceId";
UPDATE "journal_entries" j SET "channelCode" = c."code", "orderNumber" = o."orderNumber", "externalOrderId" = o."externalOrderId"
  FROM "rmas" r JOIN "sales_orders" o ON o."id" = r."salesOrderId" JOIN "sales_channels" c ON c."id" = o."salesChannelId"
 WHERE j."type" = 'COGS' AND j."referenceType" = 'RMA' AND r."id" = j."referenceId";