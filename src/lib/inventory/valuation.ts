import type { CostingMethod } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";

import type { Tx } from "../db";

import type { DecimalLike } from "./posting";

type Decimal = Prisma.Decimal;

interface ValuationBase {
  warehouseId: string;
  skuId: string;
  method: CostingMethod;
}

const ZERO = () => new Prisma.Decimal(0);
const min = (a: Decimal, b: Decimal) => (a.lt(b) ? a : b);

/**
 * Make sure the valuation row exists and take a row lock on it. Valuation is a
 * read-modify-write (new average = f(old average)), so two concurrent receipts
 * for the same SKU must queue here instead of overwriting each other.
 */
/**
 * Lock order for the whole system: valuation row FIRST, stock balance rows afterwards. Every service that touches
 * both takes this lock before it locks or updates a balance, so two of them can never wait on each other.
 */
export async function lockValuation(tx: Tx, warehouseId: string, skuId: string) {
  await tx.inventoryValuation.upsert({
    where: { warehouseId_skuId: { warehouseId, skuId } },
    create: { warehouseId, skuId },
    update: {},
  });
  await tx.$queryRaw`SELECT 1 FROM inventory_valuations WHERE "warehouseId" = ${warehouseId}::uuid AND "skuId" = ${skuId}::uuid FOR UPDATE`;
  return tx.inventoryValuation.findUniqueOrThrow({ where: { warehouseId_skuId: { warehouseId, skuId } } });
}

/**
 * The cost at which stock that appears without a purchase (a counting gain) should enter the books: the current
 * moving average of this warehouse's SKU, or the SKU's standard cost when nothing is on hand to average.
 */
export async function valuationReferenceCost(tx: Tx, input: { warehouseId: string; skuId: string; standardCost: DecimalLike }): Promise<Decimal> {
  const current = await lockValuation(tx, input.warehouseId, input.skuId);
  return current.qtyOnHand.gt(0) && current.avgUnitCost.gt(0) ? current.avgUnitCost : new Prisma.Decimal(input.standardCost);
}

/** Goods received: grow quantity, blend the moving-average cost, open a FIFO layer. */
export async function valuationReceive(
  tx: Tx,
  input: ValuationBase & {
    batchId: string;
    qty: DecimalLike;
    unitCost: DecimalLike;
    receivedAt: Date;
    goodsReceiptLineId?: string;
    /** The exact value arriving, when it is known better than quantity × unit cost (a transfer carries what left). */
    lineValue?: DecimalLike;
  },
): Promise<void> {
  const qty = new Prisma.Decimal(input.qty);
  const unitCost = new Prisma.Decimal(input.unitCost);
  const current = await lockValuation(tx, input.warehouseId, input.skuId);

  // The TOTAL is the source of truth and moves by exactly the amount the GRNI journal books for this line
  // (quantity × cost, rounded to the cent). The average is derived from it, never the other way round:
  // rebuilding the total from a 4-decimal average on every receipt let rounding error compound.
  const lineValue = input.lineValue !== undefined ? new Prisma.Decimal(input.lineValue).toDecimalPlaces(2) : qty.mul(unitCost).toDecimalPlaces(2);
  const baseValue = current.qtyOnHand.isZero() ? ZERO() : current.totalValue;
  const newQty = current.qtyOnHand.add(qty);
  const newValue = baseValue.add(lineValue);
  await tx.inventoryValuation.update({
    where: { id: current.id },
    data: {
      qtyOnHand: newQty,
      avgUnitCost: newValue.div(newQty).toDecimalPlaces(4),
      totalValue: newValue,
    },
  });

  if (input.method === "FIFO") {
    await tx.costLayer.create({
      data: {
        warehouseId: input.warehouseId,
        skuId: input.skuId,
        batchId: input.batchId,
        goodsReceiptLineId: input.goodsReceiptLineId ?? null,
        receivedAt: input.receivedAt,
        qtyReceived: qty,
        qtyRemaining: qty,
        unitCost,
      },
    });
  }
}

/**
 * Goods leave the warehouse: shrink quantity and return the unit cost of what
 * left — the FIFO layers consumed, or the current moving average.
 */
export async function valuationIssue(tx: Tx, input: ValuationBase & { qty: DecimalLike }): Promise<Decimal> {
  return (await valuationIssueValue(tx, input)).unitCost;
}

/** Same as valuationIssue, but also returns the exact value (to the cent) that left the books. */
export async function valuationIssueValue(tx: Tx, input: ValuationBase & { qty: DecimalLike }): Promise<{ unitCost: Decimal; value: Decimal }> {
  const qty = new Prisma.Decimal(input.qty);
  const current = await lockValuation(tx, input.warehouseId, input.skuId);
  if (current.qtyOnHand.lt(qty)) {
    throw new Error(`Valuation holds ${current.qtyOnHand}, cannot issue ${qty} of sku ${input.skuId}`);
  }

  let issuedValue: Decimal;
  if (input.method === "FIFO") {
    const layers = await tx.costLayer.findMany({
      where: { warehouseId: input.warehouseId, skuId: input.skuId, qtyRemaining: { gt: 0 } },
      // Lines of one receipt share a timestamp; the id (time-ordered UUIDv7) keeps the order deterministic.
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
    });
    let remaining = qty;
    issuedValue = ZERO();
    for (const layer of layers) {
      if (remaining.isZero()) break;
      const take = min(layer.qtyRemaining, remaining);
      issuedValue = issuedValue.add(take.mul(layer.unitCost));
      remaining = remaining.sub(take);
      await tx.costLayer.update({ where: { id: layer.id }, data: { qtyRemaining: layer.qtyRemaining.sub(take) } });
    }
    if (!remaining.isZero()) throw new Error(`FIFO layers exhausted for sku ${input.skuId}`);
  } else {
    // Moving average: this share of the exact total, not quantity × a rounded average.
    issuedValue = current.qtyOnHand.isZero() ? ZERO() : current.totalValue.mul(qty).div(current.qtyOnHand);
  }
  issuedValue = issuedValue.toDecimalPlaces(2);

  const newQty = current.qtyOnHand.sub(qty);
  // An empty position is worth nothing: any leftover cents of rounding must not linger.
  const remainingValue = current.totalValue.sub(issuedValue);
  const newValue = newQty.isZero() || remainingValue.isNegative() ? ZERO() : remainingValue;
  await tx.inventoryValuation.update({
    where: { id: current.id },
    data: {
      qtyOnHand: newQty,
      totalValue: newValue,
      avgUnitCost: newQty.isZero() ? current.avgUnitCost : newValue.div(newQty).toDecimalPlaces(4),
    },
  });
  return { unitCost: issuedValue.div(qty).toDecimalPlaces(4), value: issuedValue };
}
