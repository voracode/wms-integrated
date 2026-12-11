-- Multi-unit phase 1: business units as the owning dimension above warehouses.
--
-- The Vorakai group runs one WMS for four companies (business units): Vorakai, Branditall, The Tradies and
-- Licensing. Every warehouse, SKU, supplier, sales channel and integration credential belongs to exactly one unit;
-- stock of a SKU may only sit in a warehouse of the SKU's own unit, and documents may only combine parties of one
-- unit. Existing rows all move to the default unit (Vorakai). The rules below are enforced here, not only in the
-- application, so a script or a future bug cannot mix two companies' stock.

-- ── Tables ───────────────────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE "business_units" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "taxId" TEXT,
    "logoUrl" TEXT,
    "accentColor" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "business_units_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "business_units_code_format" CHECK ("code" ~ '^[A-Z0-9]{2,10}$'),
    CONSTRAINT "business_units_accent_format" CHECK ("accentColor" IS NULL OR "accentColor" ~ '^#[0-9A-Fa-f]{6}$'),
    -- The default unit receives rows created without a unit, so it must stay usable.
    CONSTRAINT "business_units_default_active" CHECK (NOT "isDefault" OR "isActive")
);

CREATE UNIQUE INDEX "business_units_code_key" ON "business_units"("code");
-- Exactly one default unit at a time (at most one by this index; the seed and this migration set one).
CREATE UNIQUE INDEX "business_units_single_default" ON "business_units"("isDefault") WHERE "isDefault";

CREATE TABLE "brands" (
    "id" UUID NOT NULL,
    "businessUnitId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "brands_businessUnitId_code_key" ON "brands"("businessUnitId", "code");
ALTER TABLE "brands" ADD CONSTRAINT "brands_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "user_business_units" (
    "userId" UUID NOT NULL,
    "businessUnitId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_business_units_pkey" PRIMARY KEY ("userId","businessUnitId")
);

CREATE INDEX "user_business_units_businessUnitId_idx" ON "user_business_units"("businessUnitId");
ALTER TABLE "user_business_units" ADD CONSTRAINT "user_business_units_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_business_units" ADD CONSTRAINT "user_business_units_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── The four units of the group ──────────────────────────────────────────────────────────────────────────────
-- Legal names, tax ids and colours are editable afterwards; codes are fixed (they appear in documents).

INSERT INTO "business_units" ("id", "code", "name", "legalName", "logoUrl", "accentColor", "isDefault", "updatedAt") VALUES
  (gen_random_uuid(), 'VRK', 'Vorakai',     'Vorakai, Lda', '/brand/vrk.png',  '#E3262B', true,  CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'BRD', 'Branditall',  'Branditall',   '/brand/brd.png',  '#F2862E', false, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'TTD', 'The Tradies', 'The Tradies',  '/brand/ttd.webp', '#E94E45', false, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'LIC', 'Licensing',   'Licensing',    '/brand/lic.png',  '#E31E24', false, CURRENT_TIMESTAMP);

-- The unit that rows created without one fall into. Used as the column DEFAULT below, so the existing application
-- keeps working until each screen and API names its unit (phases 2 and 3).
CREATE OR REPLACE FUNCTION wms_default_business_unit_id() RETURNS uuid AS $$
DECLARE
  unit_id uuid;
BEGIN
  SELECT "id" INTO unit_id FROM "business_units" WHERE "isDefault" LIMIT 1;
  IF unit_id IS NULL THEN
    RAISE EXCEPTION 'wms_unit: no default business unit is configured' USING ERRCODE = 'not_null_violation';
  END IF;
  RETURN unit_id;
END;
$$ LANGUAGE plpgsql STABLE;

-- ── Owning unit on existing tables (existing rows: the default unit) ─────────────────────────────────────────

ALTER TABLE "warehouses"        ADD COLUMN "businessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id();
ALTER TABLE "skus"              ADD COLUMN "businessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id(),
                                ADD COLUMN "brandId" UUID;
ALTER TABLE "suppliers"         ADD COLUMN "businessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id();
ALTER TABLE "sales_channels"    ADD COLUMN "businessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id();
ALTER TABLE "api_keys"          ADD COLUMN "businessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id();
ALTER TABLE "webhook_endpoints" ADD COLUMN "businessUnitId" UUID NOT NULL DEFAULT wms_default_business_unit_id();
ALTER TABLE "sku_categories"    ADD COLUMN "businessUnitId" UUID;
ALTER TABLE "users"             ADD COLUMN "allBusinessUnits" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "warehouses_businessUnitId_idx" ON "warehouses"("businessUnitId");
CREATE INDEX "skus_businessUnitId_idx" ON "skus"("businessUnitId");
CREATE INDEX "skus_brandId_idx" ON "skus"("brandId");
CREATE INDEX "suppliers_businessUnitId_idx" ON "suppliers"("businessUnitId");
CREATE INDEX "sales_channels_businessUnitId_idx" ON "sales_channels"("businessUnitId");
CREATE INDEX "api_keys_businessUnitId_idx" ON "api_keys"("businessUnitId");
CREATE INDEX "webhook_endpoints_businessUnitId_idx" ON "webhook_endpoints"("businessUnitId");
CREATE INDEX "sku_categories_businessUnitId_idx" ON "sku_categories"("businessUnitId");

ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "skus" ADD CONSTRAINT "skus_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "skus" ADD CONSTRAINT "skus_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sales_channels" ADD CONSTRAINT "sales_channels_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sku_categories" ADD CONSTRAINT "sku_categories_businessUnitId_fkey" FOREIGN KEY ("businessUnitId") REFERENCES "business_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Backfill ─────────────────────────────────────────────────────────────────────────────────────────────────

-- Users who see every warehouse see every unit; everyone else gets the units of the warehouses they work in.
UPDATE "users" SET "allBusinessUnits" = true WHERE "allWarehouses";
INSERT INTO "user_business_units" ("userId", "businessUnitId")
SELECT DISTINCT uw."userId", w."businessUnitId"
  FROM "user_warehouses" uw JOIN "warehouses" w ON w."id" = uw."warehouseId";

-- Free-text brands become Brand rows of the default unit. Spellings that differ only in case or punctuation share
-- one brand. The text column stays for now (the UI and API still read it); brandId is the reference from here on.
INSERT INTO "brands" ("id", "businessUnitId", "code", "name", "updatedAt")
SELECT gen_random_uuid(), wms_default_business_unit_id(), b.code, b.name, CURRENT_TIMESTAMP
  FROM (
    SELECT left(trim(BOTH '-' FROM upper(regexp_replace(trim("brand"), '[^A-Za-z0-9]+', '-', 'g'))), 40) AS code,
           min(trim("brand")) AS name
      FROM "skus"
     WHERE "brand" IS NOT NULL
     GROUP BY 1
  ) b
 WHERE b.code <> '';

UPDATE "skus" s SET "brandId" = b."id"
  FROM "brands" b
 WHERE s."brand" IS NOT NULL
   AND b."businessUnitId" = s."businessUnitId"
   AND b."code" = left(trim(BOTH '-' FROM upper(regexp_replace(trim(s."brand"), '[^A-Za-z0-9]+', '-', 'g'))), 40);

-- ── One unit per document and per stock row ──────────────────────────────────────────────────────────────────

-- The owning unit of a referenced row. `kind` names what the id points at; header kinds resolve a document to the
-- unit of its warehouse. NULL = no unit (a group-wide category, or a null reference): the caller skips the check.
CREATE OR REPLACE FUNCTION wms_unit_of(kind text, ref uuid) RETURNS uuid AS $$
DECLARE
  unit_id uuid;
BEGIN
  IF ref IS NULL THEN
    RETURN NULL;
  END IF;
  CASE kind
    WHEN 'unit'        THEN unit_id := ref;
    WHEN 'warehouse'   THEN SELECT "businessUnitId" INTO unit_id FROM "warehouses" WHERE "id" = ref;
    WHEN 'sku'         THEN SELECT "businessUnitId" INTO unit_id FROM "skus" WHERE "id" = ref;
    WHEN 'supplier'    THEN SELECT "businessUnitId" INTO unit_id FROM "suppliers" WHERE "id" = ref;
    WHEN 'channel'     THEN SELECT "businessUnitId" INTO unit_id FROM "sales_channels" WHERE "id" = ref;
    WHEN 'brand'       THEN SELECT "businessUnitId" INTO unit_id FROM "brands" WHERE "id" = ref;
    WHEN 'category'    THEN SELECT "businessUnitId" INTO unit_id FROM "sku_categories" WHERE "id" = ref;
    WHEN 'po'          THEN SELECT w."businessUnitId" INTO unit_id FROM "purchase_orders" h JOIN "warehouses" w ON w."id" = h."warehouseId" WHERE h."id" = ref;
    WHEN 'grn'         THEN SELECT w."businessUnitId" INTO unit_id FROM "goods_receipts" h JOIN "warehouses" w ON w."id" = h."warehouseId" WHERE h."id" = ref;
    WHEN 'so'          THEN SELECT w."businessUnitId" INTO unit_id FROM "sales_orders" h JOIN "warehouses" w ON w."id" = h."warehouseId" WHERE h."id" = ref;
    WHEN 'transfer'    THEN SELECT w."businessUnitId" INTO unit_id FROM "stock_transfers" h JOIN "warehouses" w ON w."id" = h."fromWarehouseId" WHERE h."id" = ref;
    WHEN 'count'       THEN SELECT w."businessUnitId" INTO unit_id FROM "stock_counts" h JOIN "warehouses" w ON w."id" = h."warehouseId" WHERE h."id" = ref;
    WHEN 'requisition' THEN SELECT w."businessUnitId" INTO unit_id FROM "purchase_requisitions" h JOIN "warehouses" w ON w."id" = h."warehouseId" WHERE h."id" = ref;
    WHEN 'rma'         THEN SELECT w."businessUnitId" INTO unit_id FROM "rmas" h JOIN "warehouses" w ON w."id" = h."warehouseId" WHERE h."id" = ref;
    ELSE RAISE EXCEPTION 'wms_unit_of: unknown kind %', kind;
  END CASE;
  RETURN unit_id;
END;
$$ LANGUAGE plpgsql STABLE;

-- Row trigger: the two references named by the trigger arguments (kind, column, kind, column) must belong to the
-- same business unit. A reference without a unit (NULL) is not checked.
CREATE OR REPLACE FUNCTION wms_assert_same_unit() RETURNS trigger AS $$
DECLARE
  row_json jsonb := to_jsonb(NEW);
  unit_a uuid := wms_unit_of(TG_ARGV[0], (row_json ->> TG_ARGV[1])::uuid);
  unit_b uuid := wms_unit_of(TG_ARGV[2], (row_json ->> TG_ARGV[3])::uuid);
BEGIN
  IF unit_a IS NOT NULL AND unit_b IS NOT NULL AND unit_a <> unit_b THEN
    RAISE EXCEPTION 'wms_unit: %.% and %.% belong to different business units', TG_TABLE_NAME, TG_ARGV[1], TG_TABLE_NAME, TG_ARGV[3]
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Stock and warehouse-level rows: the SKU's unit = the warehouse's unit.
CREATE TRIGGER stock_balances_same_unit BEFORE INSERT OR UPDATE OF "skuId", "warehouseId" ON "stock_balances"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');
CREATE TRIGGER stock_ledger_same_unit BEFORE INSERT ON "stock_ledger"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');
CREATE TRIGGER stock_allocations_same_unit BEFORE INSERT OR UPDATE OF "skuId", "warehouseId" ON "stock_allocations"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');
CREATE TRIGGER cost_layers_same_unit BEFORE INSERT OR UPDATE OF "skuId", "warehouseId" ON "cost_layers"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');
CREATE TRIGGER inventory_valuations_same_unit BEFORE INSERT OR UPDATE OF "skuId", "warehouseId" ON "inventory_valuations"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');
CREATE TRIGGER serial_numbers_same_unit BEFORE INSERT OR UPDATE OF "skuId", "warehouseId" ON "serial_numbers"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');
CREATE TRIGGER sku_warehouse_settings_same_unit BEFORE INSERT OR UPDATE OF "skuId", "warehouseId" ON "sku_warehouse_settings"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');
CREATE TRIGGER putaway_tasks_same_unit BEFORE INSERT OR UPDATE OF "skuId", "warehouseId" ON "putaway_tasks"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');
CREATE TRIGGER pick_tasks_same_unit BEFORE INSERT OR UPDATE OF "skuId", "warehouseId" ON "pick_tasks"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'warehouse', 'warehouseId');

-- Document headers: the counterparty belongs to the warehouse's unit; a transfer stays inside one unit (moves
-- between units become their own inter-unit document in phase 4).
CREATE TRIGGER purchase_orders_same_unit BEFORE INSERT OR UPDATE OF "supplierId", "warehouseId" ON "purchase_orders"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('supplier', 'supplierId', 'warehouse', 'warehouseId');
CREATE TRIGGER goods_receipts_same_unit BEFORE INSERT OR UPDATE OF "supplierId", "warehouseId" ON "goods_receipts"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('supplier', 'supplierId', 'warehouse', 'warehouseId');
CREATE TRIGGER purchase_requisitions_same_unit BEFORE INSERT OR UPDATE OF "supplierId", "warehouseId" ON "purchase_requisitions"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('supplier', 'supplierId', 'warehouse', 'warehouseId');
CREATE TRIGGER sales_orders_same_unit BEFORE INSERT OR UPDATE OF "salesChannelId", "warehouseId" ON "sales_orders"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('channel', 'salesChannelId', 'warehouse', 'warehouseId');
CREATE TRIGGER stock_transfers_same_unit BEFORE INSERT OR UPDATE OF "fromWarehouseId", "toWarehouseId" ON "stock_transfers"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('warehouse', 'fromWarehouseId', 'warehouse', 'toWarehouseId');

-- Document lines: the SKU belongs to the unit of the document's warehouse.
CREATE TRIGGER purchase_order_lines_same_unit BEFORE INSERT OR UPDATE OF "skuId" ON "purchase_order_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'po', 'purchaseOrderId');
CREATE TRIGGER goods_receipt_lines_same_unit BEFORE INSERT OR UPDATE OF "skuId" ON "goods_receipt_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'grn', 'goodsReceiptId');
CREATE TRIGGER sales_order_lines_same_unit BEFORE INSERT OR UPDATE OF "skuId" ON "sales_order_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'so', 'salesOrderId');
CREATE TRIGGER stock_transfer_lines_same_unit BEFORE INSERT OR UPDATE OF "skuId" ON "stock_transfer_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'transfer', 'transferId');
CREATE TRIGGER stock_count_lines_same_unit BEFORE INSERT OR UPDATE OF "skuId" ON "stock_count_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'count', 'stockCountId');
CREATE TRIGGER purchase_requisition_lines_same_unit BEFORE INSERT OR UPDATE OF "skuId" ON "purchase_requisition_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'requisition', 'requisitionId');
CREATE TRIGGER rma_lines_same_unit BEFORE INSERT OR UPDATE OF "skuId" ON "rma_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'rma', 'rmaId');

-- Master data: a SKU's brand, category (unless group-wide), suppliers and channel listings are of the SKU's unit.
CREATE TRIGGER skus_brand_same_unit BEFORE INSERT OR UPDATE OF "brandId", "businessUnitId" ON "skus"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('brand', 'brandId', 'unit', 'businessUnitId');
CREATE TRIGGER skus_category_same_unit BEFORE INSERT OR UPDATE OF "categoryId", "businessUnitId" ON "skus"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('category', 'categoryId', 'unit', 'businessUnitId');
CREATE TRIGGER sku_suppliers_same_unit BEFORE INSERT OR UPDATE OF "skuId", "supplierId" ON "sku_suppliers"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'supplier', 'supplierId');
CREATE TRIGGER channel_listings_same_unit BEFORE INSERT OR UPDATE OF "skuId", "salesChannelId" ON "channel_listings"
  FOR EACH ROW EXECUTE FUNCTION wms_assert_same_unit('sku', 'skuId', 'channel', 'salesChannelId');

-- ── Moving a row to another unit ─────────────────────────────────────────────────────────────────────────────
-- Allowed only when nothing that stays behind would end up in the other unit. Checked at COMMIT, so a warehouse
-- and the SKUs stored in it can move together in one transaction. History (ledger, journals, closed documents) is
-- not re-checked: it stays recorded as it happened.

-- Live stock that mixes units: stock on hand, unconsumed cost layers, active allocations, serials in a warehouse,
-- per-warehouse SKU settings, and open putaway / pick tasks.
CREATE OR REPLACE FUNCTION wms_unit_stock_conflict(p_warehouse uuid, p_sku uuid) RETURNS boolean AS $$
  SELECT EXISTS (
           SELECT 1 FROM "stock_balances" x JOIN "skus" s ON s."id" = x."skuId" JOIN "warehouses" w ON w."id" = x."warehouseId"
            WHERE (x."warehouseId" = p_warehouse OR x."skuId" = p_sku) AND x."qtyOnHand" <> 0 AND s."businessUnitId" <> w."businessUnitId")
      OR EXISTS (
           SELECT 1 FROM "cost_layers" x JOIN "skus" s ON s."id" = x."skuId" JOIN "warehouses" w ON w."id" = x."warehouseId"
            WHERE (x."warehouseId" = p_warehouse OR x."skuId" = p_sku) AND x."qtyRemaining" > 0 AND s."businessUnitId" <> w."businessUnitId")
      OR EXISTS (
           SELECT 1 FROM "stock_allocations" x JOIN "skus" s ON s."id" = x."skuId" JOIN "warehouses" w ON w."id" = x."warehouseId"
            WHERE (x."warehouseId" = p_warehouse OR x."skuId" = p_sku) AND x."status" = 'ACTIVE' AND s."businessUnitId" <> w."businessUnitId")
      OR EXISTS (
           SELECT 1 FROM "serial_numbers" x JOIN "skus" s ON s."id" = x."skuId" JOIN "warehouses" w ON w."id" = x."warehouseId"
            WHERE (x."warehouseId" = p_warehouse OR x."skuId" = p_sku) AND x."status" IN ('IN_STOCK', 'ALLOCATED', 'QUARANTINE')
              AND s."businessUnitId" <> w."businessUnitId")
      OR EXISTS (
           SELECT 1 FROM "sku_warehouse_settings" x JOIN "skus" s ON s."id" = x."skuId" JOIN "warehouses" w ON w."id" = x."warehouseId"
            WHERE (x."warehouseId" = p_warehouse OR x."skuId" = p_sku) AND s."businessUnitId" <> w."businessUnitId")
      OR EXISTS (
           SELECT 1 FROM "putaway_tasks" x JOIN "skus" s ON s."id" = x."skuId" JOIN "warehouses" w ON w."id" = x."warehouseId"
            WHERE (x."warehouseId" = p_warehouse OR x."skuId" = p_sku) AND x."status" NOT IN ('COMPLETED', 'CANCELLED')
              AND s."businessUnitId" <> w."businessUnitId")
      OR EXISTS (
           SELECT 1 FROM "pick_tasks" x JOIN "skus" s ON s."id" = x."skuId" JOIN "warehouses" w ON w."id" = x."warehouseId"
            WHERE (x."warehouseId" = p_warehouse OR x."skuId" = p_sku) AND x."status" NOT IN ('COMPLETED', 'SHORT_PICKED', 'CANCELLED')
              AND s."businessUnitId" <> w."businessUnitId");
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION wms_recheck_unit_move() RETURNS trigger AS $$
DECLARE
  conflict boolean := false;
BEGIN
  IF NEW."businessUnitId" IS NOT DISTINCT FROM OLD."businessUnitId" THEN
    RETURN NULL;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'warehouses' THEN
      conflict := wms_unit_stock_conflict(NEW."id", NULL);
    WHEN 'skus' THEN
      conflict := wms_unit_stock_conflict(NULL, NEW."id")
        OR EXISTS (SELECT 1 FROM "sku_suppliers" x JOIN "suppliers" p ON p."id" = x."supplierId"
                    WHERE x."skuId" = NEW."id" AND p."businessUnitId" <> NEW."businessUnitId")
        OR EXISTS (SELECT 1 FROM "channel_listings" x JOIN "sales_channels" c ON c."id" = x."salesChannelId"
                    WHERE x."skuId" = NEW."id" AND c."businessUnitId" <> NEW."businessUnitId");
    WHEN 'suppliers' THEN
      conflict := EXISTS (SELECT 1 FROM "sku_suppliers" x JOIN "skus" s ON s."id" = x."skuId"
                           WHERE x."supplierId" = NEW."id" AND s."businessUnitId" <> NEW."businessUnitId");
    WHEN 'sales_channels' THEN
      conflict := EXISTS (SELECT 1 FROM "channel_listings" x JOIN "skus" s ON s."id" = x."skuId"
                           WHERE x."salesChannelId" = NEW."id" AND s."businessUnitId" <> NEW."businessUnitId");
    WHEN 'brands' THEN
      conflict := EXISTS (SELECT 1 FROM "skus" s WHERE s."brandId" = NEW."id" AND s."businessUnitId" <> NEW."businessUnitId");
    WHEN 'sku_categories' THEN
      conflict := NEW."businessUnitId" IS NOT NULL
        AND EXISTS (SELECT 1 FROM "skus" s WHERE s."categoryId" = NEW."id" AND s."businessUnitId" <> NEW."businessUnitId");
  END CASE;
  IF conflict THEN
    RAISE EXCEPTION 'wms_unit: % % cannot move to another business unit while linked rows stay in its old unit', TG_TABLE_NAME, NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER warehouses_unit_move AFTER UPDATE OF "businessUnitId" ON "warehouses"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wms_recheck_unit_move();
CREATE CONSTRAINT TRIGGER skus_unit_move AFTER UPDATE OF "businessUnitId" ON "skus"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wms_recheck_unit_move();
CREATE CONSTRAINT TRIGGER suppliers_unit_move AFTER UPDATE OF "businessUnitId" ON "suppliers"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wms_recheck_unit_move();
CREATE CONSTRAINT TRIGGER sales_channels_unit_move AFTER UPDATE OF "businessUnitId" ON "sales_channels"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wms_recheck_unit_move();
CREATE CONSTRAINT TRIGGER brands_unit_move AFTER UPDATE OF "businessUnitId" ON "brands"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wms_recheck_unit_move();
CREATE CONSTRAINT TRIGGER sku_categories_unit_move AFTER UPDATE OF "businessUnitId" ON "sku_categories"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wms_recheck_unit_move();
