import type { AdjustmentReason, CostingMethod, ReferenceType, StockStatus } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";

import { createJournalEntry, getGlAccounts } from "../accounting";
import type { Tx } from "../db";

import { postMovement } from "./posting";
import { valuationIssueValue, valuationReceive, valuationReferenceCost } from "./valuation";

export interface AdjustmentInput {
  warehouseId: string;
  binId: string;
  skuId: string;
  batchId: string;
  status: StockStatus;
  /** Signed: positive finds stock, negative loses it. Never zero. */
  delta: number;
  reason: AdjustmentReason;
  referenceType: ReferenceType;
  referenceId: string;
  referenceNo: string;
  performedById: string;
  sku: { costingMethod: CostingMethod; standardCost: Prisma.Decimal };
  note?: string;
  occurredAt?: Date;
}

/**
 * Change stock without a purchase or a sale (counting variance, write-off): one ledger movement plus the matching
 * valuation entry. A gain enters at the current average cost; a loss leaves at the cost the valuation gives up.
 * Returns the value of the change in cents-exact decimals, signed like `delta`.
 */
export async function postAdjustment(tx: Tx, input: AdjustmentInput): Promise<{ unitCost: Prisma.Decimal; value: Prisma.Decimal }> {
  const qty = new Prisma.Decimal(input.delta);
  const at = input.occurredAt ?? new Date();
  const common = {
    warehouseId: input.warehouseId,
    binId: input.binId,
    skuId: input.skuId,
    batchId: input.batchId,
    status: input.status,
    reason: input.reason,
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    referenceNo: input.referenceNo,
    performedById: input.performedById,
    note: input.note,
    occurredAt: at,
  };

  if (qty.isPositive()) {
    const unitCost = await valuationReferenceCost(tx, { warehouseId: input.warehouseId, skuId: input.skuId, standardCost: input.sku.standardCost });
    await valuationReceive(tx, {
      warehouseId: input.warehouseId, skuId: input.skuId, method: input.sku.costingMethod, batchId: input.batchId,
      qty, unitCost, receivedAt: at,
    });
    await postMovement(tx, { ...common, qty, type: "ADJUSTMENT_IN", unitCost });
    return { unitCost, value: qty.mul(unitCost).toDecimalPlaces(2) };
  }

  const issued = await valuationIssueValue(tx, { warehouseId: input.warehouseId, skuId: input.skuId, method: input.sku.costingMethod, qty: qty.abs() });
  await postMovement(tx, { ...common, qty, type: "ADJUSTMENT_OUT", unitCost: issued.unitCost, valueChange: issued.value.neg() });
  return { unitCost: issued.unitCost, value: issued.value.neg() };
}

/**
 * One balanced journal entry for a batch of adjustments: gains debit Inventory and credit the adjustment account,
 * losses do the opposite. Returns null when there was nothing to book.
 */
export async function bookAdjustmentJournal(
  tx: Tx,
  input: {
    warehouseId: string;
    warehouseCode: string;
    referenceType: ReferenceType;
    referenceId: string;
    referenceNo: string;
    description: string;
    /** Signed values of the adjustments (positive = gain). */
    values: Prisma.Decimal[];
    at: Date;
  },
): Promise<{ entryNumber: string } | null> {
  const gain = input.values.filter((v) => v.isPositive()).reduce((s, v) => s.add(v), new Prisma.Decimal(0));
  const loss = input.values.filter((v) => v.isNegative()).reduce((s, v) => s.add(v.abs()), new Prisma.Decimal(0));
  if (gain.isZero() && loss.isZero()) return null;

  const gl = await getGlAccounts(tx);
  const lines = [
    ...(gain.gt(0) ? [{ account: gl.inventory, debit: gain, description: "Counting gain" }, { account: gl.adjustment, credit: gain, description: "Counting gain" }] : []),
    ...(loss.gt(0) ? [{ account: gl.adjustment, debit: loss, description: "Counting loss" }, { account: gl.inventory, credit: loss, description: "Counting loss" }] : []),
  ];
  return createJournalEntry(tx, {
    type: "INVENTORY_ADJUSTMENT",
    warehouseId: input.warehouseId,
    warehouseCode: input.warehouseCode,
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    referenceNo: input.referenceNo,
    description: input.description,
    lines,
    at: input.at,
  });
}
