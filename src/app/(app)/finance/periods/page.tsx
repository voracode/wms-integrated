import { LockOpen } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { formatDate, formatDateTime, toDiliDateKey } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { listPeriodCloses } from "@/lib/finance/periods";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getUnitScope } from "@/lib/unit-context";

import { closePeriodAction, reopenPeriodAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("periodClose") };
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Month-end close per unit: once a month is closed, no journal entry of that unit may be dated in it. */
export default async function PeriodsPage({ searchParams }: Props) {
  const session = await requirePermission("valuation.view");
  const [raw, t, locale, scope] = await Promise.all([searchParams, getTranslations("finance.periods"), getLocale(), getUnitScope()]);
  const manage = can(session.user.role, "finance.manage");
  const closes = await listPeriodCloses(scope.ids);
  const units = await getDb().businessUnit.findMany({ where: { id: { in: scope.ids } }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } });
  const latest = new Map<string, (typeof closes)[number]>();
  for (const c of closes) if (!latest.has(c.businessUnitId)) latest.set(c.businessUnitId, c);

  // The month just ended is the usual one to close.
  const today = toDiliDateKey(new Date());
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const lastMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("unitsTitle")}</CardTitle>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.unit")}</TableHead>
              <TableHead>{t("columns.closedThrough")}</TableHead>
              <TableHead className="text-right">{t("columns.stockValue")}</TableHead>
              <TableHead>{t("columns.closedBy")}</TableHead>
              {manage && <TableHead>{t("reopen")}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {units.map((u) => {
              const c = latest.get(u.id);
              return (
                <TableRow key={u.id}>
                  <TableCell className="font-medium">
                    {u.code} <span className="text-muted-foreground">{u.name}</span>
                  </TableCell>
                  <TableCell>{c ? formatDate(c.periodEnd, locale) : t("neverClosed")}</TableCell>
                  <TableCell className="tabular text-right">{c ? formatUSD(c.stockValue.toNumber()) : "—"}</TableCell>
                  <TableCell className="text-xs">{c ? `${c.closedBy?.name ?? "—"} · ${formatDateTime(c.closedAt, locale)}` : "—"}</TableCell>
                  {manage && (
                    <TableCell>
                      {c && (
                        <form action={reopenPeriodAction} className="flex items-center gap-2">
                          <input type="hidden" name="businessUnitId" value={u.id} />
                          <Input name="reason" placeholder={t("reopenReason")} maxLength={500} className="h-8 w-44" required />
                          <Button type="submit" variant="ghost" size="sm">
                            <LockOpen aria-hidden />
                            {t("reopen")}
                          </Button>
                        </form>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      {manage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("closeTitle")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("closeHint")}</p>
          </CardHeader>
          <CardContent>
            <ActionForm action={closePeriodAction} submitLabel={t("closeSubmit")}>
              <div className="grid gap-4 sm:grid-cols-2">
                <FieldSelect
                  name="businessUnitId"
                  label={t("columns.unit")}
                  defaultValue={units.length === 1 ? units[0]!.id : ""}
                  options={units.map((u) => ({ value: u.id, label: `${u.code} · ${u.name}` }))}
                  emptyLabel="—"
                  required
                />
                <Field name="month" label={t("month")} type="month" defaultValue={lastMonth} max={lastMonth} required />
              </div>
              <FieldTextarea name="notes" label={t("notes")} rows={2} />
            </ActionForm>
          </CardContent>
        </Card>
      )}

      {closes.length > 0 && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("historyTitle")}</CardTitle>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.unit")}</TableHead>
                <TableHead>{t("columns.periodEnd")}</TableHead>
                <TableHead className="text-right">{t("columns.stockValue")}</TableHead>
                <TableHead>{t("columns.closedBy")}</TableHead>
                <TableHead>{t("notes")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {closes.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.businessUnit.code}</TableCell>
                  <TableCell>{formatDate(c.periodEnd, locale)}</TableCell>
                  <TableCell className="tabular text-right">{formatUSD(c.stockValue.toNumber())}</TableCell>
                  <TableCell className="text-xs">{`${c.closedBy?.name ?? "—"} · ${formatDateTime(c.closedAt, locale)}`}</TableCell>
                  <TableCell className="max-w-64 truncate text-xs">{c.notes ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
