import { ArrowRight, Scale } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { formatDate, toDiliDateKey } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { interUnitPairs } from "@/lib/reports/inter-unit";
import { cn } from "@/lib/utils";
import { getUnitScope } from "@/lib/unit-context";

const BASE = "/inventory/valuation/inter-unit";
const MONTHS = 6;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("interUnitReport"))("title") };
}

/** "2026-12" → the month in Dili time (UTC+9), as [start, end). */
function monthRange(month: string): { from: Date; to: Date } {
  const [year, m] = month.split("-").map(Number) as [number, number];
  const next = m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
  return { from: new Date(`${month}-01T00:00:00+09:00`), to: new Date(`${next}-01T00:00:00+09:00`) };
}

export default async function InterUnitReportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePermission("valuation.view");
  const [raw, t, tv, locale, scope] = await Promise.all([searchParams, getTranslations("interUnitReport"), getTranslations("inventory.valuation"), getLocale(), getUnitScope()]);

  // The last few months (Dili time) to choose from; nothing chosen = every month.
  const thisMonth = toDiliDateKey(new Date()).slice(0, 7);
  const months = Array.from({ length: MONTHS }, (_, i) => {
    const [y, m] = thisMonth.split("-").map(Number) as [number, number];
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
  const month = typeof raw.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw.month) ? raw.month : null;
  const period = month ? monthRange(month) : {};

  const db = getDb();
  const units = await db.businessUnit.findMany({ select: { id: true, code: true, name: true } });
  const unit = (id: string) => units.find((u) => u.id === id);
  const pairs = await interUnitPairs(db, scope.ids, period);
  const sum = (pick: (p: (typeof pairs)[number]) => { toNumber(): number }) => pairs.reduce((s, p) => s + pick(p).toNumber(), 0);

  const open = await db.stockTransfer.findMany({
    where: {
      kind: "INTER_UNIT",
      status: { in: ["IN_TRANSIT", "PARTIALLY_RECEIVED"] },
      OR: [{ fromBusinessUnitId: { in: scope.ids } }, { toBusinessUnitId: { in: scope.ids } }],
    },
    orderBy: { shippedAt: "asc" },
    take: 50,
    include: { fromBusinessUnit: { select: { code: true } }, toBusinessUnit: { select: { code: true } }, lines: { select: { lineValue: true, qtyShipped: true, qtyReceived: true } } },
  });

  const chip = (href: string, label: string, active: boolean) => (
    <Link
      key={href}
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn("rounded-full border px-3 py-1 text-sm transition-colors", active ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}
    >
      {label}
    </Link>
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title={t("title")} description={t("description")} back={{ href: "/inventory/valuation", label: tv("title") }} />

      <nav aria-label={t("period")} className="flex flex-wrap gap-2">
        {chip(BASE, t("allTime"), !month)}
        {months.map((m) => chip(`${BASE}?month=${m}`, new Intl.DateTimeFormat(locale, { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`)), month === m))}
      </nav>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("pairs")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("pairsHint")}</p>
        </CardHeader>
        {pairs.length === 0 ? (
          <EmptyState icon={Scale} title={t("empty")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.route")}</TableHead>
                <TableHead className="text-right">{t("columns.transfers")}</TableHead>
                <TableHead className="text-right">{t("columns.sold")}</TableHead>
                <TableHead className="text-right">{t("columns.received")}</TableHead>
                <TableHead className="text-right">{t("columns.inTransit")}</TableHead>
                <TableHead className="text-right">{t("columns.cost")}</TableHead>
                <TableHead className="text-right">{t("columns.margin")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pairs.map((pair) => (
                <TableRow key={`${pair.fromUnitId}:${pair.toUnitId}`}>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5 font-mono text-sm">
                      <span title={unit(pair.fromUnitId)?.name}>{unit(pair.fromUnitId)?.code}</span>
                      <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                      <span title={unit(pair.toUnitId)?.name}>{unit(pair.toUnitId)?.code}</span>
                    </span>
                  </TableCell>
                  <TableCell className="tabular text-right">{pair.transfers}</TableCell>
                  <TableCell className="tabular text-right">{formatUSD(pair.sold)}</TableCell>
                  <TableCell className="tabular text-right">{formatUSD(pair.received)}</TableCell>
                  <TableCell className={cn("tabular text-right", pair.inTransit.gt(0) && "font-medium text-warning")}>{formatUSD(pair.inTransit)}</TableCell>
                  <TableCell className="tabular text-right text-muted-foreground">{formatUSD(pair.cost)}</TableCell>
                  <TableCell className="tabular text-right">{formatUSD(pair.margin)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className="font-medium">{t("total")}</TableCell>
                <TableCell className="tabular text-right font-medium">{pairs.reduce((s, p) => s + p.transfers, 0)}</TableCell>
                <TableCell className="tabular text-right font-medium">{formatUSD(sum((p) => p.sold))}</TableCell>
                <TableCell className="tabular text-right font-medium">{formatUSD(sum((p) => p.received))}</TableCell>
                <TableCell className="tabular text-right font-medium">{formatUSD(sum((p) => p.inTransit))}</TableCell>
                <TableCell className="tabular text-right font-medium">{formatUSD(sum((p) => p.cost))}</TableCell>
                <TableCell className="tabular text-right font-medium">{formatUSD(sum((p) => p.margin))}</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        )}
      </Card>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("open")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("openHint")}</p>
        </CardHeader>
        {open.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">{t("noneOpen")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.transfer")}</TableHead>
                <TableHead>{t("columns.route")}</TableHead>
                <TableHead>{t("columns.shipped")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
                <TableHead className="text-right">{t("columns.value")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {open.map((transfer) => (
                <TableRow key={transfer.id}>
                  <TableCell>
                    <Link href={`/inventory/transfers/${transfer.id}`} className="font-mono font-medium text-primary hover:underline">
                      {transfer.transferNumber}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono text-sm">
                    {transfer.fromBusinessUnit.code} → {transfer.toBusinessUnit.code}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{transfer.shippedAt ? formatDate(transfer.shippedAt, locale) : "—"}</TableCell>
                  <TableCell>
                    <StatusBadge status={transfer.status} />
                  </TableCell>
                  <TableCell className="tabular text-right">{formatUSD(transfer.lines.reduce((s, l) => s + (l.lineValue?.toNumber() ?? 0), 0))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
