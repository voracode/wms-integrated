-- Phase 5: database-level guarantees for the outbound and returns flow. The services keep to these rules; the
-- constraints make sure nothing else (a script, a future bug) can break them.

-- A sales-order line: what is reserved + cancelled never exceeds what was ordered, and each stage is a subset of
-- the one before (picked ⊆ reserved, packed ⊆ picked, shipped ⊆ packed).
ALTER TABLE "sales_order_lines" DROP CONSTRAINT "sales_order_lines_qty_valid";
ALTER TABLE "sales_order_lines"
  ADD CONSTRAINT "sales_order_lines_qty_valid" CHECK (
    "qtyOrdered" > 0
    AND "qtyAllocated" >= 0 AND "qtyPicked" >= 0 AND "qtyPacked" >= 0 AND "qtyShipped" >= 0 AND "qtyCancelled" >= 0
    AND "qtyAllocated" + "qtyCancelled" <= "qtyOrdered"
    AND "qtyPicked" <= "qtyAllocated"
    AND "qtyPacked" <= "qtyPicked"
    AND "qtyShipped" <= "qtyPacked"
  );

ALTER TABLE "package_items"
  ADD CONSTRAINT "package_items_qty_positive" CHECK ("qty" > 0);

ALTER TABLE "rma_lines"
  ADD CONSTRAINT "rma_lines_qty_valid" CHECK (
    "qtyRequested" > 0 AND "qtyReceived" >= 0 AND "qtyReceived" <= "qtyRequested"
    AND "qtyRestocked" >= 0 AND "qtyReturnedToSupplier" >= 0 AND "qtyWrittenOff" >= 0
    AND "qtyRestocked" + "qtyReturnedToSupplier" + "qtyWrittenOff" <= "qtyReceived"
  );

-- One carton is open per order at a time, and an order has at most one live shipment.
CREATE UNIQUE INDEX "packages_one_open_per_order" ON "packages"("salesOrderId") WHERE "status" = 'OPEN';
CREATE UNIQUE INDEX "shipments_one_live_per_order" ON "shipments"("salesOrderId") WHERE "status" <> 'CANCELLED';

-- A serial number is in at most one carton.
CREATE UNIQUE INDEX "package_items_serial_once" ON "package_items"("serialNumberId") WHERE "serialNumberId" IS NOT NULL;
