import { Prisma } from "@/generated/prisma/client";
import type { SettlementKind } from "@/generated/prisma/client";

import { createJournalEntry, getGlAccounts } from "../accounting";
import { diliLocalToUtc, isDateKey, parseDateOnly, toDiliDateKey } from "../datetime";
import { getDb, type Tx } from "../db";
import { auditAs, DomainError, requireBusinessUnit, requireCan, type Actor } from "../domain";
import { nextNumber } from "../numbering";
import { enqueueEvent } from "../outbox";

/**
 * What the units of the group owe each other, read from their own books.
 *
 * Every inter-unit journal entry names the other unit (counterpartyUnitId), so a unit's receivable from another one is
 * the balance of its intercompany receivable account over the entries with that counterparty, and its payable the
 * balance of its intercompany payable account. The seller books the receivable when it ships, the buyer the payable
 * when the goods arrive, so the two sides differ by what is on the road, by claims not yet decided and by returns on
 * their way back.
 *
 * A settlement takes the balances down in both books at once:
 *   PAYMENT  the payer pays the payee: payer Dr payable / Cr cash, payee Dr cash / Cr receivable.
 *   NETTING  two units that owe each other set the debts off: each books Dr payable / Cr receivable.
 */

export interface PairBalance {
  unitId: string;
  counterpartyId: string;
  /** What the counterparty owes this unit (debit balance of the intercompany receivable account). */
  receivable: Prisma.Decimal;
  /** What this unit owes the counterparty (credit balance of the intercompany payable account). */
  payable: Prisma.Decimal;
}

interface BalanceRow {
  unit_id: string;
  counterparty_id: string;
  receivable: Prisma.Decimal | null;
  payable: Prisma.Decimal | null;
}

const ZERO = new Prisma.Decimal(0);

async function accountCodes(db: Pick<Tx, "systemSetting">) {
  const gl = await getGlAccounts(db as Tx);
  return { receivable: gl.intercompanyReceivable.code, payable: gl.intercompanyPayable.code };
}

/** Balances of `unitIds` with every other unit they have dealt with, optionally only up to (and including) a date. */
export async function interUnitBalances(db: Pick<Tx, "$queryRaw" | "systemSetting">, unitIds: string[], options: { through?: Date } = {}): Promise<PairBalance[]> {
  if (unitIds.length === 0) return [];
  const codes = await accountCodes(db);
  const through = options.through ?? new Date("9999-12-31T00:00:00Z");
  const rows = await db.$queryRaw<BalanceRow[]>`
    SELECT e."businessUnitId"::text AS unit_id, e."counterpartyUnitId"::text AS counterparty_id,
           sum(CASE WHEN l."accountCode" = ${codes.receivable} THEN l."debit" - l."credit" ELSE 0 END) AS receivable,
           sum(CASE WHEN l."accountCode" = ${codes.payable} THEN l."credit" - l."debit" ELSE 0 END) AS payable
      FROM "journal_entries" e
      JOIN "journal_lines" l ON l."journalEntryId" = e."id"
     WHERE e."counterpartyUnitId" IS NOT NULL
       AND e."businessUnitId" = ANY(${unitIds}::uuid[])
       AND e."entryDate" <= ${through}::date
     GROUP BY 1, 2
     ORDER BY 1, 2`;
  return rows.map((row) => ({
    unitId: row.unit_id,
    counterpartyId: row.counterparty_id,
    receivable: new Prisma.Decimal(row.receivable ?? 0).toDecimalPlaces(2),
    payable: new Prisma.Decimal(row.payable ?? 0).toDecimalPlaces(2),
  }));
}

export interface StatementRow {
  entryNumber: string;
  entryDate: Date;
  type: string;
  referenceType: string;
  referenceNo: string | null;
  description: string | null;
  /** Change of the receivable from the counterparty (+ = it owes more). */
  receivable: Prisma.Decimal;
  /** Change of the payable to the counterparty (+ = this unit owes more). */
  payable: Prisma.Decimal;
  /** Running net position after this entry: receivable - payable (+ = the counterparty owes this unit). */
  net: Prisma.Decimal;
}

/** Most entries one statement lists; past this the closing balance is still exact, and the reader narrows the dates. */
export const STATEMENT_MAX_ROWS = 2000;

export interface Statement {
  opening: { receivable: Prisma.Decimal; payable: Prisma.Decimal; net: Prisma.Decimal };
  rows: StatementRow[];
  /** More entries in the period than STATEMENT_MAX_ROWS: only the first are listed. */
  truncated: boolean;
  closing: { receivable: Prisma.Decimal; payable: Prisma.Decimal; net: Prisma.Decimal };
}

interface StatementDbRow {
  entry_number: string;
  entry_date: Date;
  type: string;
  reference_type: string;
  reference_no: string | null;
  description: string | null;
  receivable: Prisma.Decimal | null;
  payable: Prisma.Decimal | null;
}

/** Account statement of one unit with one counterparty, between two dates (inclusive, as date keys YYYY-MM-DD). */
export async function interUnitStatement(
  unitId: string,
  counterpartyId: string,
  period: { fromKey: string; toKey: string },
  maxRows: number = STATEMENT_MAX_ROWS,
): Promise<Statement> {
  const db = getDb();
  const codes = await accountCodes(db);
  const from = parseDateOnly(period.fromKey);
  const to = parseDateOnly(period.toKey);
  const sums = await db.$queryRaw<{ receivable: Prisma.Decimal | null; payable: Prisma.Decimal | null }[]>`
    SELECT sum(CASE WHEN l."accountCode" = ${codes.receivable} THEN l."debit" - l."credit" ELSE 0 END) AS receivable,
           sum(CASE WHEN l."accountCode" = ${codes.payable} THEN l."credit" - l."debit" ELSE 0 END) AS payable
      FROM "journal_entries" e JOIN "journal_lines" l ON l."journalEntryId" = e."id"
     WHERE e."businessUnitId" = ${unitId}::uuid AND e."counterpartyUnitId" = ${counterpartyId}::uuid AND e."entryDate" < ${from}::date`;
  const rows = await db.$queryRaw<StatementDbRow[]>`
    SELECT e."entryNumber" AS entry_number, e."entryDate" AS entry_date, e."type"::text AS type, e."referenceType"::text AS reference_type,
           e."referenceNo" AS reference_no, e."description" AS description,
           sum(CASE WHEN l."accountCode" = ${codes.receivable} THEN l."debit" - l."credit" ELSE 0 END) AS receivable,
           sum(CASE WHEN l."accountCode" = ${codes.payable} THEN l."credit" - l."debit" ELSE 0 END) AS payable
      FROM "journal_entries" e JOIN "journal_lines" l ON l."journalEntryId" = e."id"
     WHERE e."businessUnitId" = ${unitId}::uuid AND e."counterpartyUnitId" = ${counterpartyId}::uuid
       AND e."entryDate" >= ${from}::date AND e."entryDate" <= ${to}::date
     GROUP BY e."id"
     ORDER BY e."entryDate", e."createdAt", e."entryNumber"
     LIMIT ${maxRows + 1}`;
  const truncated = rows.length > maxRows;
  if (truncated) rows.length = maxRows;

  const openingReceivable = new Prisma.Decimal(sums[0]?.receivable ?? 0);
  const openingPayable = new Prisma.Decimal(sums[0]?.payable ?? 0);
  let receivable = openingReceivable;
  let payable = openingPayable;
  const out: StatementRow[] = [];
  for (const row of rows) {
    const r = new Prisma.Decimal(row.receivable ?? 0);
    const p = new Prisma.Decimal(row.payable ?? 0);
    // Entries that do not touch either account (none today) would only clutter the statement.
    if (r.isZero() && p.isZero()) continue;
    receivable = receivable.add(r);
    payable = payable.add(p);
    out.push({
      entryNumber: row.entry_number, entryDate: row.entry_date, type: row.type, referenceType: row.reference_type, referenceNo: row.reference_no,
      description: row.description, receivable: r, payable: p, net: receivable.sub(payable),
    });
  }
  if (truncated) {
    // The listed rows stop early: the closing balance comes from all entries up to the end of the period.
    const through = await db.$queryRaw<{ receivable: Prisma.Decimal | null; payable: Prisma.Decimal | null }[]>`
      SELECT sum(CASE WHEN l."accountCode" = ${codes.receivable} THEN l."debit" - l."credit" ELSE 0 END) AS receivable,
             sum(CASE WHEN l."accountCode" = ${codes.payable} THEN l."credit" - l."debit" ELSE 0 END) AS payable
        FROM "journal_entries" e JOIN "journal_lines" l ON l."journalEntryId" = e."id"
       WHERE e."businessUnitId" = ${unitId}::uuid AND e."counterpartyUnitId" = ${counterpartyId}::uuid AND e."entryDate" <= ${to}::date`;
    receivable = new Prisma.Decimal(through[0]?.receivable ?? 0);
    payable = new Prisma.Decimal(through[0]?.payable ?? 0);
  }
  return {
    opening: { receivable: openingReceivable, payable: openingPayable, net: openingReceivable.sub(openingPayable) },
    rows: out,
    truncated,
    closing: { receivable, payable, net: receivable.sub(payable) },
  };
}

export interface SettlementInput {
  kind: SettlementKind;
  /** PAYMENT: the unit that pays. NETTING: either of the two units. */
  payerUnitId: string;
  payeeUnitId: string;
  amount: number;
  /** Date key YYYY-MM-DD (Dili); today when left out. May not lie in the future. */
  settledOn?: string;
  reference?: string | null;
  notes?: string | null;
}

async function pairBalances(db: Pick<Tx, "$queryRaw" | "systemSetting">, payerUnitId: string, payeeUnitId: string) {
  const balances = await interUnitBalances(db, [payerUnitId, payeeUnitId]);
  const of = (unitId: string, counterpartyId: string) =>
    balances.find((b) => b.unitId === unitId && b.counterpartyId === counterpartyId) ?? { receivable: ZERO, payable: ZERO };
  return { payer: of(payerUnitId, payeeUnitId), payee: of(payeeUnitId, payerUnitId) };
}

function limitOf(kind: SettlementKind, pair: Awaited<ReturnType<typeof pairBalances>>): Prisma.Decimal {
  const { payer, payee } = pair;
  if (kind === "PAYMENT") {
    // A payment clears what the payer owes on balance (an overpayment the other way included), as far as both books
    // agree it is owed.
    const payerOwes = payer.payable.sub(payer.receivable);
    const payeeIsOwed = payee.receivable.sub(payee.payable);
    return Prisma.Decimal.max(Prisma.Decimal.min(payerOwes, payeeIsOwed), ZERO);
  }
  // Netting sets off the debts both ways, as far as both books agree on each of them.
  const owed = Prisma.Decimal.min(payer.payable, payee.receivable);
  const back = Prisma.Decimal.min(payee.payable, payer.receivable);
  return Prisma.Decimal.max(Prisma.Decimal.min(owed, back), ZERO);
}

/** The most a settlement between the two units may be for, read from both books. */
export async function settlementLimit(db: Pick<Tx, "$queryRaw" | "systemSetting">, kind: SettlementKind, payerUnitId: string, payeeUnitId: string): Promise<Prisma.Decimal> {
  return limitOf(kind, await pairBalances(db, payerUnitId, payeeUnitId));
}

/** Record a payment or a netting between two units, with the journal entries in both books. */
export async function recordSettlement(actor: Actor, input: SettlementInput): Promise<{ id: string; settlementNumber: string }> {
  requireCan(actor, "finance.manage");
  if (input.payerUnitId === input.payeeUnitId) throw new DomainError("settlementSameUnit");
  // Both books get an entry: the admin must have both units.
  requireBusinessUnit(actor, input.payerUnitId);
  requireBusinessUnit(actor, input.payeeUnitId);
  // Exact decimal check: 19.99 * 100 is not 1999 in floating point.
  if (!Number.isFinite(input.amount) || input.amount <= 0 || new Prisma.Decimal(input.amount).decimalPlaces() > 2) throw new DomainError("invalidQuantity");
  const amount = new Prisma.Decimal(input.amount).toDecimalPlaces(2);

  const todayKey = toDiliDateKey(new Date());
  const dateKey = input.settledOn || todayKey;
  if (!isDateKey(dateKey) || dateKey > todayKey) throw new DomainError("settlementDateInvalid");
  // Midday in Dili, so the entries carry that date whatever the clock says.
  const at = diliLocalToUtc({ year: Number(dateKey.slice(0, 4)), month: Number(dateKey.slice(5, 7)), day: Number(dateKey.slice(8, 10)), hour: 12, minute: 0, second: 0 });

  return getDb().$transaction(async (tx) => {
    // One settlement per pair of units at a time, so two clerks cannot both pay the same balance.
    const [low, high] = [input.payerUnitId, input.payeeUnitId].sort();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`settle:${low}:${high}`}))`;

    const payer = await tx.businessUnit.findUnique({ where: { id: input.payerUnitId }, select: { id: true, code: true, currency: true, isActive: true } });
    const payee = await tx.businessUnit.findUnique({ where: { id: input.payeeUnitId }, select: { id: true, code: true, currency: true, isActive: true } });
    if (!payer || !payee) throw new DomainError("notFound");
    if (payer.currency !== payee.currency) throw new DomainError("settlementCurrencyMismatch");

    // A settlement dated in a month being closed waits for the close (closePeriod takes the same lock), so it is
    // either in before the month is closed or refused by the period check after.
    for (const unitId of [low, high]) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`period:${unitId}`}))`;

    const pair = await pairBalances(tx, payer.id, payee.id);
    const limit = limitOf(input.kind, pair);
    if (amount.gt(limit)) throw new DomainError("settlementExceedsBalance", { max: limit.toFixed(2) });

    const settlement = await tx.interUnitSettlement.create({
      data: {
        settlementNumber: await nextNumber(tx, input.kind === "PAYMENT" ? "PAY" : "NET", payer.code, at),
        kind: input.kind, payerUnitId: payer.id, payeeUnitId: payee.id, amount, currency: payer.currency,
        settledOn: parseDateOnly(dateKey), reference: input.reference?.trim() || null, notes: input.notes?.trim() || null, createdById: actor.id,
      },
      select: { id: true, settlementNumber: true },
    });

    const gl = await getGlAccounts(tx);
    const base = { type: "INTER_UNIT_SETTLEMENT", referenceType: "INTER_UNIT_SETTLEMENT", referenceId: settlement.id, referenceNo: settlement.settlementNumber, at } as const;
    if (input.kind === "PAYMENT") {
      // The payer clears its payable first; what is left refunds an overpayment it received (a credit balance on its
      // receivable). The payee mirrors it: its receivable first, then an overpayment it made (a debit balance on its payable).
      const payable = Prisma.Decimal.min(amount, Prisma.Decimal.max(pair.payer.payable, ZERO));
      const receivable = Prisma.Decimal.min(amount, Prisma.Decimal.max(pair.payee.receivable, ZERO));
      const text = input.reference?.trim() || settlement.settlementNumber;
      await createJournalEntry(tx, {
        ...base, businessUnitId: payer.id, counterpartyUnitId: payee.id, description: `Payment ${settlement.settlementNumber} to ${payee.code}`,
        lines: [
          ...(payable.gt(0) ? [{ account: gl.intercompanyPayable, debit: payable, description: `Paid to ${payee.code}` }] : []),
          ...(amount.gt(payable) ? [{ account: gl.intercompanyReceivable, debit: amount.sub(payable), description: `Refund to ${payee.code}` }] : []),
          { account: gl.cash, credit: amount, description: text },
        ],
      });
      await createJournalEntry(tx, {
        ...base, businessUnitId: payee.id, counterpartyUnitId: payer.id, description: `Payment ${settlement.settlementNumber} from ${payer.code}`,
        lines: [
          { account: gl.cash, debit: amount, description: text },
          ...(receivable.gt(0) ? [{ account: gl.intercompanyReceivable, credit: receivable, description: `Received from ${payer.code}` }] : []),
          ...(amount.gt(receivable) ? [{ account: gl.intercompanyPayable, credit: amount.sub(receivable), description: `Refund from ${payer.code}` }] : []),
        ],
      });
    } else {
      for (const [unit, other] of [[payer, payee], [payee, payer]] as const) {
        await createJournalEntry(tx, {
          ...base, businessUnitId: unit.id, counterpartyUnitId: other.id, description: `Netting ${settlement.settlementNumber} with ${other.code}`,
          lines: [
            { account: gl.intercompanyPayable, debit: amount, description: `Set off against ${other.code}` },
            { account: gl.intercompanyReceivable, credit: amount, description: `Set off against ${other.code}` },
          ],
        });
      }
    }

    // Each unit's own systems hear of their side of it (webhook endpoints belong to one unit).
    for (const [unit, side, other] of [[payer, "payer", payee], [payee, "payee", payer]] as const) {
      await enqueueEvent(tx, {
        aggregateType: "InterUnitSettlement",
        aggregateId: settlement.id,
        eventType: "settlement.recorded",
        dedupeKey: `settlement.recorded:${settlement.id}:${unit.id}`,
        businessUnitId: unit.id,
        correlationId: settlement.settlementNumber,
        payload: {
          settlementNumber: settlement.settlementNumber, kind: input.kind, side, businessUnit: unit.code, counterpartyUnit: other.code,
          payerUnit: payer.code, payeeUnit: payee.code, amount: amount.toFixed(2), currency: payer.currency, settledOn: dateKey,
          reference: input.reference?.trim() || null,
        },
      });
    }

    await auditAs(tx, actor, {
      action: input.kind === "PAYMENT" ? "interunit.payment" : "interunit.netting",
      entityType: "InterUnitSettlement",
      entityId: settlement.id,
      after: { settlementNumber: settlement.settlementNumber, payer: payer.code, payee: payee.code, amount: amount.toFixed(2), settledOn: dateKey, reference: input.reference ?? null },
    });
    return settlement;
  });
}

/** Settlements in which one of `unitIds` took part, newest first. */
export async function listSettlements(unitIds: string[], take = 100) {
  return getDb().interUnitSettlement.findMany({
    where: { OR: [{ payerUnitId: { in: unitIds } }, { payeeUnitId: { in: unitIds } }] },
    orderBy: [{ settledOn: "desc" }, { createdAt: "desc" }],
    take,
    include: { payer: { select: { code: true, name: true } }, payee: { select: { code: true, name: true } }, createdBy: { select: { name: true } } },
  });
}
