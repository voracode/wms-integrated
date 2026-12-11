import type { JournalType, ReferenceType } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";

import { toDiliDateKey, parseDateOnly } from "./datetime";
import type { Tx } from "./db";
import { DomainError } from "./domain";
import { enqueueEvent } from "./outbox";
import { nextNumber } from "./numbering";

export type GlKey = "inventory" | "grni" | "cogs" | "adjustment" | "intercompanyReceivable" | "intercompanyPayable" | "intercompanySales" | "cash" | "inventoryInTransit";
export interface GlAccount {
  code: string;
  name: string;
}

const DEFAULTS: Record<GlKey, GlAccount> = {
  inventory: { code: "1300", name: "Inventory" },
  grni: { code: "2105", name: "Goods Received Not Invoiced" },
  cogs: { code: "5000", name: "Cost of Goods Sold" },
  adjustment: { code: "5900", name: "Inventory Adjustment" },
  intercompanyReceivable: { code: "1350", name: "Intercompany Receivable" },
  intercompanyPayable: { code: "2150", name: "Intercompany Payable" },
  intercompanySales: { code: "4100", name: "Intercompany Sales" },
  cash: { code: "1000", name: "Cash at Bank" },
  inventoryInTransit: { code: "1310", name: "Inventory in Transit to Stores" },
};

const SETTING_KEY: Record<GlKey, string> = {
  inventory: "finance.gl.inventory",
  grni: "finance.gl.grni",
  cogs: "finance.gl.cogs",
  adjustment: "finance.gl.inventory_adjustment",
  intercompanyReceivable: "finance.gl.intercompany_receivable",
  intercompanyPayable: "finance.gl.intercompany_payable",
  intercompanySales: "finance.gl.intercompany_sales",
  cash: "finance.gl.cash",
  inventoryInTransit: "finance.gl.inventory_in_transit",
};

/** GL account codes from system settings, falling back to the chart-of-accounts defaults. */
export async function getGlAccounts(tx: Tx): Promise<Record<GlKey, GlAccount>> {
  const rows = await tx.systemSetting.findMany({ where: { key: { in: Object.values(SETTING_KEY) } } });
  const read = (key: GlKey): GlAccount => {
    const value = rows.find((r) => r.key === SETTING_KEY[key])?.value as Partial<GlAccount> | undefined;
    return value?.code ? { code: value.code, name: value.name ?? DEFAULTS[key].name } : DEFAULTS[key];
  };
  return Object.fromEntries((Object.keys(DEFAULTS) as GlKey[]).map((key) => [key, read(key)])) as Record<GlKey, GlAccount>;
}

export const INTER_UNIT_MARKUP_KEY = "finance.interunit.markup_percent";

/** The markup, in percent of cost, that one business unit charges another for goods (0 = at cost). */
export async function getInterUnitMarkup(tx: Pick<Tx, "systemSetting">): Promise<Prisma.Decimal> {
  const row = await tx.systemSetting.findUnique({ where: { key: INTER_UNIT_MARKUP_KEY } });
  const value = typeof row?.value === "number" ? row.value : Number(row?.value);
  return Number.isFinite(value) && value >= 0 && value <= 200 ? new Prisma.Decimal(value) : new Prisma.Decimal(0);
}

/** Channel and order numbers of a sales order, carried on its COGS journals. */
export async function orderJournalRef(tx: Tx, salesOrderId: string): Promise<{ channelCode: string; orderNumber: string; externalOrderId: string | null }> {
  const order = await tx.salesOrder.findUniqueOrThrow({
    where: { id: salesOrderId },
    select: { orderNumber: true, externalOrderId: true, salesChannel: { select: { code: true } } },
  });
  return { channelCode: order.salesChannel.code, orderNumber: order.orderNumber, externalOrderId: order.externalOrderId };
}

export interface JournalLineInput {
  account: GlAccount;
  debit?: Prisma.Decimal | number | string;
  credit?: Prisma.Decimal | number | string;
  description?: string;
  skuId?: string;
}

/**
 * Create a PENDING journal entry and the outbox event that carries it to the
 * accounting system. The database refuses to commit an entry whose debits and
 * credits differ (deferred constraint trigger), so a wrong journal can never
 * be persisted; this function also checks first for a clearer error.
 *
 * The entry belongs to the books of the warehouse's business unit (the database fills the unit in), in its currency. An
 * entry of a unit as a whole (an inter-unit settlement) names the unit instead of a warehouse.
 */
export async function createJournalEntry(
  tx: Tx,
  input: {
    type: JournalType;
    referenceType: ReferenceType;
    referenceId: string;
    referenceNo: string;
    description: string;
    lines: JournalLineInput[];
    at?: Date;
    /** Inter-unit entries: the other unit, owed or owing. */
    counterpartyUnitId?: string;
    /** COGS of an order: the channel and order behind it. */
    order?: { channelCode: string; orderNumber: string; externalOrderId: string | null };
  } & ({ warehouseId: string; warehouseCode: string } | { businessUnitId: string; warehouseId?: undefined }),
): Promise<{ id: string; entryNumber: string }> {
  const at = input.at ?? new Date();
  const debit = input.lines.reduce((s, l) => s.add(new Prisma.Decimal(l.debit ?? 0)), new Prisma.Decimal(0));
  const credit = input.lines.reduce((s, l) => s.add(new Prisma.Decimal(l.credit ?? 0)), new Prisma.Decimal(0));
  if (!debit.equals(credit)) throw new Error(`Unbalanced journal: debit ${debit} vs credit ${credit}`);

  const entryNumber = await nextNumber(tx, "JE", "GLOBAL", at);
  const total = debit.toDecimalPlaces(2);
  const unitSelect = { id: true, code: true, currency: true } as const;
  const businessUnit = "businessUnitId" in input
    ? await tx.businessUnit.findUniqueOrThrow({ where: { id: input.businessUnitId }, select: unitSelect })
    : (await tx.warehouse.findUniqueOrThrow({ where: { id: input.warehouseId }, select: { businessUnit: { select: unitSelect } } })).businessUnit;
  // A closed month takes no more entries (the database refuses them too; this says it in words).
  const entryDate = parseDateOnly(toDiliDateKey(at));
  const closed = await tx.accountingPeriodClose.findFirst({ where: { businessUnitId: businessUnit.id, periodEnd: { gte: entryDate } }, select: { periodEnd: true } });
  if (closed) throw new DomainError("periodClosed", { unit: businessUnit.code, date: closed.periodEnd.toISOString().slice(0, 10) });
  const counterparty = input.counterpartyUnitId
    ? await tx.businessUnit.findUniqueOrThrow({ where: { id: input.counterpartyUnitId }, select: { code: true } })
    : null;

  const entry = await tx.journalEntry.create({
    data: {
      entryNumber,
      type: input.type,
      status: "PENDING",
      warehouseId: input.warehouseId ?? null,
      businessUnitId: businessUnit.id,
      counterpartyUnitId: input.counterpartyUnitId ?? null,
      channelCode: input.order?.channelCode ?? null,
      orderNumber: input.order?.orderNumber ?? null,
      externalOrderId: input.order?.externalOrderId ?? null,
      entryDate,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      referenceNo: input.referenceNo,
      currency: businessUnit.currency,
      totalAmount: total,
      description: input.description,
      lines: {
        create: input.lines.map((line, i) => ({
          lineNo: i + 1,
          accountCode: line.account.code,
          accountName: line.account.name,
          debit: new Prisma.Decimal(line.debit ?? 0).toDecimalPlaces(2),
          credit: new Prisma.Decimal(line.credit ?? 0).toDecimalPlaces(2),
          description: line.description ?? null,
          skuId: line.skuId ?? null,
        })),
      },
    },
    select: { id: true },
  });

  const eventId = await enqueueEvent(tx, {
    aggregateType: "JournalEntry",
    aggregateId: entry.id,
    eventType: "journal.created",
    dedupeKey: `journal.created:${entry.id}`,
    warehouseId: input.warehouseId ?? null,
    businessUnitId: businessUnit.id,
    correlationId: input.referenceNo,
    payload: {
      entryNumber,
      type: input.type,
      warehouse: input.warehouseId ? input.warehouseCode : null,
      businessUnit: businessUnit.code,
      counterpartyUnit: counterparty?.code ?? null,
      channel: input.order?.channelCode ?? null,
      orderNumber: input.order?.orderNumber ?? null,
      externalOrderId: input.order?.externalOrderId ?? null,
      reference: input.referenceNo,
      currency: businessUnit.currency,
      total: total.toFixed(2),
      lines: input.lines.map((l) => ({
        account: l.account.code,
        debit: new Prisma.Decimal(l.debit ?? 0).toFixed(2),
        credit: new Prisma.Decimal(l.credit ?? 0).toFixed(2),
      })),
    },
  });
  await tx.journalEntry.update({ where: { id: entry.id }, data: { outboxEventId: eventId } });

  return { id: entry.id, entryNumber };
}
