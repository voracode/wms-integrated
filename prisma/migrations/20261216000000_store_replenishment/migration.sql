-- Store replenishment: a channel whose orders restock the unit's own shop. Shipping such an order moves the goods'
-- value to inventory in transit (they stay the unit's) instead of booking cost of goods sold.

-- CreateEnum
CREATE TYPE "ChannelFulfilment" AS ENUM ('CUSTOMER', 'STORE_REPLENISHMENT');

-- AlterEnum
ALTER TYPE "JournalType" ADD VALUE 'STORE_REPLENISHMENT';

-- AlterTable
ALTER TABLE "sales_channels" ADD COLUMN "fulfilment" "ChannelFulfilment" NOT NULL DEFAULT 'CUSTOMER';

-- AlterTable
ALTER TABLE "sales_orders" ADD COLUMN "fulfilment" "ChannelFulfilment" NOT NULL DEFAULT 'CUSTOMER';

-- The Mr. Loriku shop orders its replenishment through ML-TOKO.
UPDATE "sales_channels" SET "fulfilment" = 'STORE_REPLENISHMENT' WHERE "code" = 'ML-TOKO';

-- Its orders not yet shipped follow; those already shipped keep CUSTOMER, matching the cost-of-goods journals they
-- were booked with (a later return must reverse what was actually booked).
UPDATE "sales_orders" o SET "fulfilment" = c."fulfilment"
  FROM "sales_channels" c
 WHERE c."id" = o."salesChannelId" AND c."fulfilment" <> 'CUSTOMER' AND o."status" NOT IN ('SHIPPED', 'DELIVERED', 'RETURNED');

-- An order's fulfilment is fixed once it exists: its shipment and returns are booked by it.
CREATE OR REPLACE FUNCTION wms_sales_order_fulfilment_fixed() RETURNS trigger AS $$
BEGIN
  IF NEW."fulfilment" IS DISTINCT FROM OLD."fulfilment" THEN
    RAISE EXCEPTION 'The fulfilment of a sales order cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sales_orders_fulfilment_fixed BEFORE UPDATE OF "fulfilment" ON "sales_orders"
  FOR EACH ROW EXECUTE FUNCTION wms_sales_order_fulfilment_fixed();
