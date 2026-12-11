import type { JournalType, ReferenceType } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";

import { toDiliDateKey, parseDateOnly } from "./datetime";
import type { Tx } from "./db";
import { enqueueEvent } from "./outbox";
import { nextNumber } from "./numbering";

export type GlKey = "inventory" | "grni" | "cogs" | "adjustment" | "intercompanyReceivable" | "intercompanyPayable" | "intercompanySales";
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
};

const SETTING_KEY: Record<GlKey, string> = {
  inventory: "finance.gl.inventory",
  grni: "finance.gl.grni",
  cogs: "finance.gl.cogs",
  adjustment: "finance.gl.inventory_adjustment",
  intercompanyReceivable: "finance.gl.intercompany_receivable",
  intercompanyPayable: "finance.gl.intercompany_payable",
  intercompanySales: "finance.gl.intercompany_sales",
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
 * The entry belongs to the books of the warehouse's business unit (the database fills the unit in), in its currency.
 */
export async function createJournalEntry(
  tx: Tx,
  input: {
    type: JournalType;
    warehouseId: string;
    warehouseCode: string;
    referenceType: ReferenceType;
    referenceId: string;
    referenceNo: string;
    description: string;
    lines: JournalLineInput[];
    at?: Date;
  },
): Promise<{ id: string; entryNumber: string }> {
  const at = input.at ?? new Date();
  const debit = input.lines.reduce((s, l) => s.add(new Prisma.Decimal(l.debit ?? 0)), new Prisma.Decimal(0));
  const credit = input.lines.reduce((s, l) => s.add(new Prisma.Decimal(l.credit ?? 0)), new Prisma.Decimal(0));
  if (!debit.equals(credit)) throw new Error(`Unbalanced journal: debit ${debit} vs credit ${credit}`);

  const entryNumber = await nextNumber(tx, "JE", "GLOBAL", at);
  const total = debit.toDecimalPlaces(2);
  const { businessUnit } = await tx.warehouse.findUniqueOrThrow({ where: { id: input.warehouseId }, select: { businessUnit: { select: { code: true, currency: true } } } });

  const entry = await tx.journalEntry.create({
    data: {
      entryNumber,
      type: input.type,
      status: "PENDING",
      warehouseId: input.warehouseId,
      entryDate: parseDateOnly(toDiliDateKey(at)),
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
    warehouseId: input.warehouseId,
    correlationId: input.referenceNo,
    payload: {
      entryNumber,
      type: input.type,
      warehouse: input.warehouseCode,
      businessUnit: businessUnit.code,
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
