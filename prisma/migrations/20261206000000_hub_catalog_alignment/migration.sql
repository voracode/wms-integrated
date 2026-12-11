-- Phase 6: the seeded default integration keys and endpoints used scope and event names from the first sketch of the
-- Integration Hub. Align the UNTOUCHED defaults (exact old values only; anything an administrator edited is left alone)
-- with the names the hub really publishes and understands.
UPDATE "api_keys" SET "scopes" = ARRAY['skus:write','purchase-orders:write','requisitions:read','requisitions:write','receipts:read']
 WHERE "name" = 'ERP integration key' AND "scopes" = ARRAY['skus:write','purchase-orders:write','requisitions:read','receipts:read'];
UPDATE "api_keys" SET "scopes" = ARRAY['journals:read','journals:write','valuation:read']
 WHERE "name" = 'Accounting integration key' AND "scopes" = ARRAY['journals:read','valuation:read'];
UPDATE "api_keys" SET "scopes" = ARRAY['orders:read','orders:write','stock:read','shipments:read']
 WHERE "name" = 'Marketplace integration key' AND "scopes" = ARRAY['orders:write','stock:read','shipments:read'];
UPDATE "api_keys" SET "scopes" = ARRAY['shipments:read','shipments:write','tracking:write']
 WHERE "name" = 'TMS integration key' AND "scopes" = ARRAY['shipments:write','tracking:write'];

UPDATE "webhook_endpoints" SET "subscribedEvents" = ARRAY['grn.created','grn.completed','requisition.approved']
 WHERE "name" = 'ERP webhook' AND "subscribedEvents" = ARRAY['grn.created','requisition.drafted','sku.sync_requested'];
UPDATE "webhook_endpoints" SET "subscribedEvents" = ARRAY['journal.created']
 WHERE "name" = 'Accounting webhook' AND "subscribedEvents" = ARRAY['journal.created','stock.adjusted'];
UPDATE "webhook_endpoints" SET "subscribedEvents" = ARRAY['shipment.created']
 WHERE "name" = 'TMS webhook' AND "subscribedEvents" = ARRAY['shipment.booking_requested','shipment.pickup_requested'];