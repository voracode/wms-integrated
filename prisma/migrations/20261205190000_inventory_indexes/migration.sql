-- Phase 4 review: lot screens and "which warehouses hold this lot" scan stock_balances by batch alone.
CREATE INDEX IF NOT EXISTS "stock_balances_batchId_idx" ON "stock_balances"("batchId");
