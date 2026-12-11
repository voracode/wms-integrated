import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { formatDate, isDateKey, toDiliDateKey } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { interUnitStatement, STATEMENT_MAX_ROWS } from "@/lib/finance/intercompany";
import { requirePermission } from "@/lib/rbac/guards";
import { visibleUnitIds } from "@/lib/unit-context";
import { isUuid } from "@/lib/validation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("finance.interUnit"))("statementTitle") };
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Account statement of one unit with another: opening balance, each entry, closing balance. */
export default async function StatementPage({ searchParams }: Props) {
  await requirePermission("valuation.view");
  const [raw, t, locale, visible] = await Promise.all([searchParams, getTranslations("finance.interUnit"), getLocale(), visibleUnitIds()]);
  const unitId = one(raw.unit);
  const withId = one(raw.with);
  if (!isUuid(unitId) || !isUuid(withId) || unitId === withId || !visible.includes(unitId)) notFound();

  const today = toDiliDateKey(new Date());
  const defaultFrom = `${Number(today.slice(0, 4)) - (today.slice(5, 7) <= "03" ? 1 : 0)}-${String(((Number(today.slice(5, 7)) + 8) % 12) + 1).padStart(2, "0")}-01`;
  const fromKey = isDateKey(one(raw.from)) ? one(raw.from) : defaultFrom;
  // An end before the start reads as the start: the statement, its form and its closing line all say the same.
  const asked = isDateKey(one(raw.to)) ? one(raw.to) : today;
  const toKey = asked < fromKey ? fromKey : asked;

  const units = await getDb().businessUnit.findMany({ where: { id: { in: [unitId, withId] } }, select: { id: true, code: true, name: true } });
  const unit = units.find((u) => u.id === unitId);
  const other = units.find((u) => u.id === withId);
  if (!unit || !other) notFound();
  const statement = await interUnitStatement(unitId, withId, { fromKey, toKey });
  const money = (v: { isZero(): boolean; toNumber(): number }) => (v.isZero() ? "—" : formatUSD(v.toNumber()));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={t("statementTitle")}
        description={t("statementDescription", { unit: unit.name, other: other.name })}
        back={{ href: "/finance/inter-unit", label: t("title") }}
      />
      <form method="get" className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
        <input type="hidden" name="unit" value={unitId} />
        <input type="hidden" name="with" value={withId} />
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>{t("from")}</span>
          <Input type="date" name="from" defaultValue={fromKey} className="w-40" />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          <span>{t("to")}</span>
          <Input type="date" name="to" defaultValue={toKey} className="w-40" />
        </label>
        <Button type="submit" variant="outline">{t("show")}</Button>
      </form>

      <Card className="gap-0 overflow-hidden py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.date")}</TableHead>
              <TableHead>{t("columns.entry")}</TableHead>
              <TableHead>{t("columns.description")}</TableHead>
              <TableHead className="text-right">{t("columns.receivable")}</TableHead>
              <TableHead className="text-right">{t("columns.payable")}</TableHead>
              <TableHead className="text-right">{t("columns.net")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow className="bg-muted/40">
              <TableCell colSpan={3} className="font-medium">{t("opening", { date: formatDate(fromKey, locale) })}</TableCell>
              <TableCell className="tabular text-right">{money(statement.opening.receivable)}</TableCell>
              <TableCell className="tabular text-right">{money(statement.opening.payable)}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatUSD(statement.opening.net.toNumber())}</TableCell>
            </TableRow>
            {statement.rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-6 text-center text-sm text-muted-foreground">{t("noEntries")}</TableCell>
              </TableRow>
            )}
            {statement.rows.map((row) => (
              <TableRow key={row.entryNumber}>
                <TableCell className="whitespace-nowrap">{formatDate(row.entryDate, locale)}</TableCell>
                <TableCell className="font-mono text-xs">
                  {row.entryNumber}
                  {row.referenceNo && <span className="block text-muted-foreground">{row.referenceNo}</span>}
                </TableCell>
                <TableCell className="max-w-72 text-sm">{row.description ?? row.type}</TableCell>
                <TableCell className="tabular text-right">{money(row.receivable)}</TableCell>
                <TableCell className="tabular text-right">{money(row.payable)}</TableCell>
                <TableCell className="tabular text-right">{formatUSD(row.net.toNumber())}</TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell colSpan={3} className="font-medium">{t("closing", { date: formatDate(toKey, locale) })}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatUSD(statement.closing.receivable.toNumber())}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatUSD(statement.closing.payable.toNumber())}</TableCell>
              <TableCell className="tabular text-right font-medium">{formatUSD(statement.closing.net.toNumber())}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </Card>
      {statement.truncated && <p className="text-sm text-warning">{t("statementTruncated", { n: STATEMENT_MAX_ROWS })}</p>}
      <p className="text-xs text-muted-foreground">{t("netHint", { unit: unit.code, other: other.code })}</p>
    </div>
  );
}
