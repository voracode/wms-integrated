import { getDb } from "../../db";
import { DomainError } from "../../domain";
import { getEnv } from "../../env";

import { decodeCursor, encodeCursor } from "./handler";

/**
 * Read-only feeds for the ERP and accounting systems. Each is a stream in creation order with an opaque cursor: a
 * consumer stores `nextCursor` and asks for "everything after this" next time, so nothing is missed or read twice, however
 * many rows arrive in between. Every feed holds only the documents of the calling key's business unit (of its warehouses).
 */

interface Page {
  limit: number;
  cursor?: string;
}

/**
 * Feeds follow rows by when they LAST CHANGED, not when they were created: a goods receipt that finishes hours after it
 * started, a requisition that is approved later, a journal that is acknowledged, all come round again (consumers upsert by
 * the document number). Two guards keep a consumer from skipping rows:
 *  • the cursor is `(updatedAt, id)`, a total order, so rows with equal times are neither skipped nor repeated;
 *  • only rows unchanged for API_FEED_SETTLE_MS (default 5 s) are returned, so a long transaction that commits just after a
 *    shorter, later-stamped one still lands behind the cursor's horizon instead of being passed over.
 */
function keyset(cursor: string | undefined) {
  const horizon = { updatedAt: { lte: new Date(Date.now() - getEnv().API_FEED_SETTLE_MS) } };
  if (cursor === undefined) return horizon;
  const decoded = decodeCursor(cursor);
  if (!decoded) throw new DomainError("cursorInvalid");
  return { AND: [horizon, { OR: [{ updatedAt: { gt: decoded.at } }, { updatedAt: decoded.at, id: { gt: decoded.id } }] }] };
}

function paged<T extends { id: string; updatedAt: Date }>(rows: T[], limit: number): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  // The cursor always points at the last row returned, so a consumer that has caught up simply asks again later.
  return { items, nextCursor: last ? encodeCursor(last.updatedAt, last.id) : null };
}
export async function listRequisitions(businessUnitId: string, page: Page, status?: string) {
  const rows = await getDb().purchaseRequisition.findMany({
    where: { warehouse: { businessUnitId }, ...(status ? { status: status as never } : {}), ...keyset(page.cursor) },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: page.limit + 1,
    include: { warehouse: { select: { code: true } }, supplier: { select: { code: true, name: true } }, lines: { orderBy: { lineNo: "asc" }, include: { sku: { select: { code: true } } } } },
  });
  const { items, nextCursor } = paged(rows, page.limit);
  return {
    nextCursor,
    items: items.map((r) => ({
      prNumber: r.prNumber, status: r.status, trigger: r.trigger, warehouse: r.warehouse.code, supplier: r.supplier ? { code: r.supplier.code, name: r.supplier.name } : null,
      neededBy: r.neededBy?.toISOString().slice(0, 10) ?? null, externalRef: r.externalRef, createdAt: r.createdAt.toISOString(),
      lines: r.lines.map((l) => ({ lineNo: l.lineNo, sku: l.sku.code, qtySuggested: l.qtySuggested.toString(), qtyApproved: l.qtyApproved?.toString() ?? null, estimatedUnitCost: l.estimatedUnitCost.toString() })),
    })),
  };
}

export async function listReceipts(businessUnitId: string, page: Page) {
  const rows = await getDb().goodsReceipt.findMany({
    where: { warehouse: { businessUnitId }, status: { not: "RECEIVING" }, ...keyset(page.cursor) },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: page.limit + 1,
    include: {
      warehouse: { select: { code: true } }, supplier: { select: { code: true } }, purchaseOrder: { select: { poNumber: true, externalId: true } },
      lines: { include: { sku: { select: { code: true } } }, orderBy: { id: "asc" } },
    },
  });
  const { items, nextCursor } = paged(rows, page.limit);
  return {
    nextCursor,
    items: items.map((r) => ({
      grnNumber: r.grnNumber, status: r.status, warehouse: r.warehouse.code, supplier: r.supplier.code, deliveryNote: r.deliveryNoteNo,
      purchaseOrder: r.purchaseOrder ? { poNumber: r.purchaseOrder.poNumber, externalId: r.purchaseOrder.externalId } : null,
      receivedAt: r.receivedAt.toISOString(), completedAt: r.completedAt?.toISOString() ?? null,
      lines: r.lines.map((l) => ({ sku: l.sku.code, received: l.qtyReceived.toString(), passed: l.qtyPassed.toString(), damaged: l.qtyDamaged.toString(), quarantined: l.qtyQuarantined.toString() })),
    })),
  };
}

export async function listJournals(businessUnitId: string, page: Page, status?: string) {
  const rows = await getDb().journalEntry.findMany({
    where: { businessUnitId, ...(status ? { status: status as never } : {}), ...keyset(page.cursor) },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: page.limit + 1,
    include: { warehouse: { select: { code: true } }, counterparty: { select: { code: true } }, lines: { orderBy: { lineNo: "asc" } } },
  });
  const { items, nextCursor } = paged(rows, page.limit);
  return {
    nextCursor,
    items: items.map((j) => ({
      entryNumber: j.entryNumber, type: j.type, status: j.status, warehouse: j.warehouse?.code ?? null, entryDate: j.entryDate.toISOString().slice(0, 10), currency: j.currency,
      total: j.totalAmount.toFixed(2), reference: j.referenceNo, description: j.description, externalJournalId: j.externalJournalId, failureReason: j.failureReason,
      // Shop replenishments ship as orders too: the channel tells them apart from sales when the books are posted.
      channel: j.channelCode, orderNumber: j.orderNumber, externalOrderId: j.externalOrderId, counterpartyUnit: j.counterparty?.code ?? null,
      lines: j.lines.map((l) => ({ account: l.accountCode, name: l.accountName, debit: l.debit.toFixed(2), credit: l.credit.toFixed(2) })),
    })),
  };
}

/** Current inventory value per SKU and warehouse (a snapshot, paged by SKU code and warehouse). */
export async function listValuation(businessUnitId: string, page: Page) {
  const decoded = page.cursor ? Buffer.from(page.cursor, "base64url").toString("utf8").split("|") : null;
  if (page.cursor && (!decoded || decoded.length !== 2)) throw new DomainError("cursorInvalid");
  const rows = await getDb().inventoryValuation.findMany({
    where: { warehouse: { businessUnitId }, ...(decoded ? { OR: [{ sku: { code: { gt: decoded[0]! } } }, { sku: { code: decoded[0]! }, warehouse: { code: { gt: decoded[1]! } } }] } : {}) },
    orderBy: [{ sku: { code: "asc" } }, { warehouse: { code: "asc" } }],
    take: page.limit + 1,
    include: { sku: { select: { code: true } }, warehouse: { select: { code: true } } },
  });
  const items = rows.slice(0, page.limit);
  const last = items.at(-1);
  return {
    nextCursor: rows.length > page.limit && last ? Buffer.from(`${last.sku.code}|${last.warehouse.code}`).toString("base64url") : null,
    items: items.map((v) => ({ sku: v.sku.code, warehouse: v.warehouse.code, quantity: v.qtyOnHand.toString(), averageUnitCost: v.avgUnitCost.toString(), totalValue: v.totalValue.toFixed(2) })),
  };
}
