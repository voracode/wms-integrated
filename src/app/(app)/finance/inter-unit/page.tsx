import { HandCoins, Handshake, ScrollText } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { formatDate } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { interUnitBalances, listSettlements } from "@/lib/finance/intercompany";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getUnitScope } from "@/lib/unit-context";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("interUnitBalances") };
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** What the units owe each other, from their intercompany accounts, and the payments and nettings recorded so far. */
export default async function InterUnitBalancesPage({ searchParams }: Props) {
  const session = await requirePermission("valuation.view");
  const [raw, t, locale, scope] = await Promise.all([searchParams, getTranslations("finance.interUnit"), getLocale(), getUnitScope()]);
  const db = getDb();
  const [balances, settlements, units] = await Promise.all([
    interUnitBalances(db, scope.ids),
    listSettlements(scope.ids, 50),
    db.businessUnit.findMany({ select: { id: true, code: true, name: true } }),
  ]);
  const unitById = new Map(units.map((u) => [u.id, u]));
  const manage = can(session.user.role, "finance.manage");
  const rows = balances.filter((b) => !b.receivable.isZero() || !b.payable.isZero());

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          manage ? (
            <Button asChild>
              <Link href="/finance/inter-unit/settle">
                <HandCoins aria-hidden />
                {t("settle")}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <Notice searchParams={raw} />

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("balancesTitle")}</CardTitle>
        </CardHeader>
        {rows.length === 0 ? (
          <EmptyState icon={Handshake} title={t("noBalances")} description={t("noBalancesHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.unit")}</TableHead>
                <TableHead>{t("columns.counterparty")}</TableHead>
                <TableHead className="text-right">{t("columns.receivable")}</TableHead>
                <TableHead className="text-right">{t("columns.payable")}</TableHead>
                <TableHead className="text-right">{t("columns.net")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((b) => {
                const unit = unitById.get(b.unitId);
                const other = unitById.get(b.counterpartyId);
                const net = b.receivable.sub(b.payable);
                const owes = net.isNegative();
                return (
                  <TableRow key={`${b.unitId}:${b.counterpartyId}`}>
                    <TableCell className="font-medium">{unit?.code}</TableCell>
                    <TableCell>{other?.code}</TableCell>
                    <TableCell className="tabular text-right">{formatUSD(b.receivable)}</TableCell>
                    <TableCell className="tabular text-right">{formatUSD(b.payable)}</TableCell>
                    <TableCell className="tabular text-right font-medium">
                      {formatUSD(net.abs())}{" "}
                      {!net.isZero() && (
                        <Badge variant="outline" className="ml-1">
                          {owes ? t("owes", { unit: other?.code ?? "" }) : t("isOwed", { unit: other?.code ?? "" })}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button asChild variant="ghost" size="sm">
                          <Link href={`/finance/inter-unit/statement?unit=${b.unitId}&with=${b.counterpartyId}`}>
                            <ScrollText aria-hidden />
                            {t("statement")}
                          </Link>
                        </Button>
                        {manage && owes && (
                          <Button asChild variant="ghost" size="sm">
                            <Link href={`/finance/inter-unit/settle?payer=${b.unitId}&payee=${b.counterpartyId}`}>
                              <HandCoins aria-hidden />
                              {t("pay")}
                            </Link>
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("settlementsTitle")}</CardTitle>
        </CardHeader>
        {settlements.length === 0 ? (
          <p className="px-6 py-5 text-sm text-muted-foreground">{t("noSettlements")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.number")}</TableHead>
                <TableHead>{t("columns.date")}</TableHead>
                <TableHead>{t("columns.kind")}</TableHead>
                <TableHead>{t("columns.between")}</TableHead>
                <TableHead className="text-right">{t("columns.amount")}</TableHead>
                <TableHead>{t("columns.reference")}</TableHead>
                <TableHead>{t("columns.by")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {settlements.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-mono text-xs">{s.settlementNumber}</TableCell>
                  <TableCell>{formatDate(s.settledOn, locale)}</TableCell>
                  <TableCell>{t(`kinds.${s.kind}`)}</TableCell>
                  <TableCell>
                    {s.kind === "PAYMENT" ? `${s.payer.code} → ${s.payee.code}` : `${s.payer.code} ⇄ ${s.payee.code}`}
                  </TableCell>
                  <TableCell className="tabular text-right">{formatUSD(s.amount)}</TableCell>
                  <TableCell className="max-w-48 truncate text-xs">{s.reference ?? "—"}</TableCell>
                  <TableCell className="text-xs">{s.createdBy?.name ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
