import type {
  AdjustmentReason,
  ReferenceType,
  StockMovementType,
  StockStatus,
} from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";

import type { Tx } from "../db";
import { DomainError } from "../domain";

/**
 * The ONLY code path that changes stock. Every change is one signed, append-only
 * StockLedger row plus the matching StockBalance update, in the caller's
 * transaction — so balances can always be rebuilt from the ledger.
 */

type Decimal = Prisma.Decimal;
export type DecimalLike = number | string | Decimal;

/**
 * A removal that the stock on hand cannot cover. It is a DomainError (code `insufficientStock`), so a screen shows
 * the translated message instead of crashing; `detail` says which balance, for the logs.
 */
export class InsufficientStockError extends DomainError {
  readonly detail: string;

  constructor(detail: string, options?: { cause?: unknown }) {
    super("insufficientStock");
    this.name = "InsufficientStockError";
    this.message = `Insufficient stock: ${detail}`;
    this.detail = detail;
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
  }
}

export interface MovementInput {
  warehouseId: string;
  binId: string;
  skuId: string;
  batchId: string;
  status: StockStatus;
  /** Signed quantity: positive adds stock to the bin, negative removes it. */
  qty: DecimalLike;
  type: StockMovementType;
  referenceType: ReferenceType;
  referenceId?: string;
  referenceNo?: string;
  reason?: AdjustmentReason;
  note?: string;
  performedById?: string;
  correlationId?: string;
  serialNumberId?: string;
  unitCost?: DecimalLike;
  /** The exact signed value of the movement when it is not simply quantity × the (4-decimal) unit cost. */
  valueChange?: DecimalLike;
  occurredAt?: Date;
  /** Picking: the removed stock also consumes the same amount of allocation. */
  consumeAllocated?: boolean;
}

/**
 * The database CHECK constraints are the last line of defence; recognise the two that mean "not enough stock".
 * Any OTHER check violation is a different bug and must surface as itself, not be mislabelled as a shortage.
 */
function isStockConstraintViolation(error: unknown): boolean {
  const text = error instanceof Error ? `${error.message} ${JSON.stringify((error as { meta?: unknown }).meta ?? "")}` : "";
  return /stock_balances_qty_valid|stock_ledger_qty_after_nonneg/i.test(text);
}

/** Prisma's "record to update not found" — a removal from a balance that does not exist. */
const isMissingRecord = (error: unknown): boolean => (error as { code?: string } | null)?.code === "P2025";

/**
 * Apply one movement. The balance change is a single atomic statement, so
 * concurrent movements on the same bin cannot lose updates, and the quantity
 * after the movement is read back from that same statement.
 *
 *  • Additions use an upsert (INSERT … ON CONFLICT DO UPDATE).
 *  • Removals use a plain UPDATE. They must NOT upsert: PostgreSQL checks the
 *    proposed INSERT row against CHECK constraints *before* resolving the
 *    conflict, so an upsert carrying a negative quantity would be rejected even
 *    though the resulting balance is valid.
 *
 * Returns the on-hand quantity of the balance key right after the movement.
 */
export async function postMovement(tx: Tx, input: MovementInput): Promise<Decimal> {
  const qty = new Prisma.Decimal(input.qty);
  if (qty.isZero()) throw new Error("A stock movement cannot have zero quantity");
  const at = input.occurredAt ?? new Date();

  const where = {
    binId_skuId_batchId_status: {
      binId: input.binId,
      skuId: input.skuId,
      batchId: input.batchId,
      status: input.status,
    },
  };

  let balance;
  try {
    balance = qty.isPositive()
      ? await tx.stockBalance.upsert({
          where,
          create: {
            warehouseId: input.warehouseId,
            binId: input.binId,
            skuId: input.skuId,
            batchId: input.batchId,
            status: input.status,
            qtyOnHand: qty,
            lastMovementAt: at,
          },
          update: { qtyOnHand: { increment: qty }, version: { increment: 1 }, lastMovementAt: at },
        })
      : await tx.stockBalance.update({
          where,
          data: {
            qtyOnHand: { increment: qty },
            ...(input.consumeAllocated ? { qtyAllocated: { decrement: qty.abs() } } : {}),
            version: { increment: 1 },
            lastMovementAt: at,
          },
        });
  } catch (error) {
    if (isMissingRecord(error) || isStockConstraintViolation(error)) {
      throw new InsufficientStockError(`sku ${input.skuId} in bin ${input.binId} (${input.status}), movement ${qty}`, {
        cause: error,
      });
    }
    throw error;
  }

  const unitCost = input.unitCost === undefined ? null : new Prisma.Decimal(input.unitCost);
  await tx.stockLedger.create({
    data: {
      warehouseId: input.warehouseId,
      binId: input.binId,
      skuId: input.skuId,
      batchId: input.batchId,
      serialNumberId: input.serialNumberId ?? null,
      movementType: input.type,
      stockStatus: input.status,
      qtyChange: qty,
      qtyAfter: balance.qtyOnHand,
      unitCost,
      valueChange: input.valueChange !== undefined ? new Prisma.Decimal(input.valueChange) : unitCost ? qty.mul(unitCost).toDecimalPlaces(2) : null,
      referenceType: input.referenceType,
      referenceId: input.referenceId ?? null,
      referenceNo: input.referenceNo ?? null,
      reason: input.reason ?? null,
      note: input.note ?? null,
      performedById: input.performedById ?? null,
      correlationId: input.correlationId ?? null,
      occurredAt: at,
    },
  });

  return balance.qtyOnHand;
}

export interface TransferInput extends Omit<MovementInput, "binId" | "status" | "qty" | "consumeAllocated"> {
  fromBinId: string;
  fromStatus: StockStatus;
  toBinId: string;
  toStatus: StockStatus;
  qty: DecimalLike;
}

/**
 * Move stock between two balance keys (bin and/or status). Writes the OUT row
 * first, so a shortage fails before anything is added; both rows share a
 * correlationId.
 */
export async function postTransfer(tx: Tx, input: TransferInput, correlationId: string): Promise<void> {
  const { fromBinId, fromStatus, toBinId, toStatus, qty, ...rest } = input;
  const amount = new Prisma.Decimal(qty);
  await postMovement(tx, { ...rest, correlationId, binId: fromBinId, status: fromStatus, qty: amount.neg() });
  await postMovement(tx, { ...rest, correlationId, binId: toBinId, status: toStatus, qty: amount });
}
