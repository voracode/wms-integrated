-- Phase 7 analytics read whole Dili days per warehouse; these indexes keep those windows off full scans.
CREATE INDEX IF NOT EXISTS "sales_orders_warehouseId_orderedAt_idx" ON "sales_orders"("warehouseId", "orderedAt");
CREATE INDEX IF NOT EXISTS "sales_orders_warehouseId_shippedAt_idx" ON "sales_orders"("warehouseId", "shippedAt");
CREATE INDEX IF NOT EXISTS "sales_orders_warehouseId_cancelledAt_idx" ON "sales_orders"("warehouseId", "cancelledAt");
CREATE INDEX IF NOT EXISTS "goods_receipts_warehouseId_receivedAt_idx" ON "goods_receipts"("warehouseId", "receivedAt");
CREATE INDEX IF NOT EXISTS "rmas_warehouseId_requestedAt_idx" ON "rmas"("warehouseId", "requestedAt");
CREATE INDEX IF NOT EXISTS "labor_logs_warehouseId_startedAt_idx" ON "labor_logs"("warehouseId", "startedAt");