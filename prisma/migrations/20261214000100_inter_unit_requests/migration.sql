-- AlterTable
ALTER TABLE "goods_receipts" ADD COLUMN     "stockTransferId" UUID;

-- CreateTable
CREATE TABLE "stock_transfer_request_lines" (
    "id" UUID NOT NULL,
    "transferId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "skuId" UUID NOT NULL,
    "qty" DECIMAL(14,3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_transfer_request_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_transfer_request_lines_skuId_idx" ON "stock_transfer_request_lines"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_request_lines_transferId_lineNo_key" ON "stock_transfer_request_lines"("transferId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_stockTransferId_key" ON "goods_receipts"("stockTransferId");

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_stockTransferId_fkey" FOREIGN KEY ("stockTransferId") REFERENCES "stock_transfers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_request_lines" ADD CONSTRAINT "stock_transfer_request_lines_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "stock_transfers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_request_lines" ADD CONSTRAINT "stock_transfer_request_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A request line names the RECEIVING unit's SKU; a GRN for a transfer is in its destination warehouse.
CREATE OR REPLACE FUNCTION wms_transfer_request_line_unit() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "stock_transfers" t JOIN "skus" s ON s."id" = NEW."skuId"
                  WHERE t."id" = NEW."transferId" AND s."businessUnitId" = t."toBusinessUnitId") THEN
    RAISE EXCEPTION 'wms_unit: a transfer request line names a SKU of the receiving unit' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_transfer_request_lines_unit BEFORE INSERT OR UPDATE OF "skuId", "transferId" ON "stock_transfer_request_lines"
  FOR EACH ROW EXECUTE FUNCTION wms_transfer_request_line_unit();

CREATE OR REPLACE FUNCTION wms_grn_transfer() RETURNS trigger AS $$
BEGIN
  IF NEW."stockTransferId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "stock_transfers" t WHERE t."id" = NEW."stockTransferId" AND t."toWarehouseId" = NEW."warehouseId" AND t."kind" = 'INTER_UNIT') THEN
    RAISE EXCEPTION 'wms_unit: a goods receipt for a transfer is made in its destination warehouse' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER goods_receipts_transfer BEFORE INSERT OR UPDATE OF "stockTransferId", "warehouseId" ON "goods_receipts"
  FOR EACH ROW EXECUTE FUNCTION wms_grn_transfer();