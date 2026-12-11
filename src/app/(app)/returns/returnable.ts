import type { RmaStatus } from "@/generated/prisma/client";
import type { getDb } from "@/lib/db";

type Db = ReturnType<typeof getDb>;

/** Return requests whose lines still count against what a customer may send back (the set createRma checks). */
export const ACTIVE_RMA_STATUSES: RmaStatus[] = ["RMA_PENDING", "AUTHORIZED", "IN_TRANSIT", "RECEIVED", "INSPECTED", "COMPLETED"];

/** Orders a return can be opened against. */
export const RETURNABLE_ORDER_STATUSES = ["SHIPPED", "DELIVERED"] as const;

export interface ReturnableLine {
  id: string;
  lineNo: number;
  skuCode: string;
  skuName: string;
  serial: boolean;
  shipped: number;
  /** Units already covered by other active returns. */
  committed: number;
  returnable: number;
  /** Serial numbers shipped on this line that no active return covers yet (serial-tracked lines only). */
  serials: string[];
}

/** Shipped lines of an order with what can still come back: shipped minus what other active returns already cover. */
export async function loadReturnableLines(db: Db, orderId: string): Promise<ReturnableLine[]> {
  const lines = await db.salesOrderLine.findMany({
    where: { salesOrderId: orderId, qtyShipped: { gt: 0 } },
    orderBy: { lineNo: "asc" },
    include: { sku: { select: { code: true, name: true, trackingType: true } } },
  });
  if (lines.length === 0) return [];

  const lineIds = lines.map((l) => l.id);
  const committed = await db.rmaLine.groupBy({
    by: ["salesOrderLineId"],
    where: { salesOrderLineId: { in: lineIds }, rma: { status: { in: ACTIVE_RMA_STATUSES } } },
    _sum: { qtyRequested: true },
  });
  const committedBy = new Map(committed.map((row) => [row.salesOrderLineId, row._sum.qtyRequested?.toNumber() ?? 0]));

  const serialLineIds = lines.filter((l) => l.sku.trackingType === "SERIAL").map((l) => l.id);
  const units =
    serialLineIds.length === 0
      ? []
      : await db.serialNumber.findMany({
          where: { salesOrderLineId: { in: serialLineIds }, status: "SHIPPED", rmaLines: { none: { rma: { status: { in: ACTIVE_RMA_STATUSES } } } } },
          orderBy: { serialNo: "asc" },
          take: 2000,
          select: { salesOrderLineId: true, serialNo: true },
        });

  return lines.map((line) => {
    const shipped = line.qtyShipped.toNumber();
    const taken = committedBy.get(line.id) ?? 0;
    return {
      id: line.id,
      lineNo: line.lineNo,
      skuCode: line.sku.code,
      skuName: line.sku.name,
      serial: line.sku.trackingType === "SERIAL",
      shipped,
      committed: taken,
      returnable: Math.max(0, Math.round((shipped - taken) * 1000) / 1000),
      serials: units.filter((u) => u.salesOrderLineId === line.id).map((u) => u.serialNo),
    };
  });
}
