import type { BatchStatus } from "@/generated/prisma/client";

import { getDb } from "../db";
import { auditAs, DomainError, requireCan, type Actor } from "../domain";

/**
 * Put a lot on hold (BLOCKED, QUARANTINE) or release it again. A lot that is not AVAILABLE is never allocated or
 * shipped; its stock stays where it is. Lots are shared across warehouses, so a user without access to every warehouse
 * may only act on a lot that has stock in one of theirs.
 */
export async function setBatchStatus(actor: Actor, batchId: string, status: Extract<BatchStatus, "AVAILABLE" | "BLOCKED" | "QUARANTINE">): Promise<void> {
  requireCan(actor, "inventory.batches.manage");

  await getDb().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM batches WHERE id = ${batchId}::uuid FOR UPDATE`;
    const batch = await tx.batch.findUnique({ where: { id: batchId }, include: { sku: { select: { code: true } } } });
    if (!batch || batch.isDefault) throw new DomainError("notFound");

    if (!actor.allWarehouses) {
      const mine = await tx.stockBalance.count({ where: { batchId, warehouseId: { in: [...actor.warehouseIds] }, qtyOnHand: { gt: 0 } } });
      if (mine === 0) throw new DomainError("forbidden");
    }
    // EXPIRED is a fact about the date, not a state anyone sets or clears.
    if (batch.status === "EXPIRED") throw new DomainError("invalidState");
    if (batch.status === status) return;

    await tx.batch.update({ where: { id: batchId }, data: { status } });
    await auditAs(tx, actor, {
      action: status === "AVAILABLE" ? "batch.release" : "batch.hold",
      entityType: "Batch",
      entityId: batchId,
      before: { status: batch.status },
      after: { status },
      metadata: { sku: batch.sku.code, batchNo: batch.batchNo },
    });
  });
}
