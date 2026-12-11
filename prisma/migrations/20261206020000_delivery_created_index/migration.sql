-- Phase 6 review: the delivery log is read newest first and counted on every refresh.
CREATE INDEX IF NOT EXISTS "webhook_deliveries_createdAt_idx" ON "webhook_deliveries"("createdAt");
