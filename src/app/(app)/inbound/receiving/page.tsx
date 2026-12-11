import { PackageCheck, ScanLine } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { daysUntil, formatDate, formatDateOnlyDisplay } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { openReceivingByNumberAction, startReceivingAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbound.receiving"))("title") };
}

export default async function ReceivingQueuePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("inbound.view");
  const raw = await searchParams;
  const [t, tPo, locale, scope] = await Promise.all([
    getTranslations("inbound.receiving"),
    getTranslations("inbound.po"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const canReceive = can(session.user.role, "inbound.receive");
  const multi = scope.ids.length > 1;

  const db = getDb();
  const open = await db.goodsReceipt.findMany({
    where: { warehouseId: { in: scope.ids }, status: { in: ["RECEIVING", "QC_PENDING", "PUTAWAY_PENDING"] } },
    orderBy: { createdAt: "asc" },
    include: {
      supplier: { select: { name: true } },
      purchaseOrder: { select: { poNumber: true } },
      stockTransfer: { select: { transferNumber: true } },
      warehouse: { select: { code: true } },
      _count: { select: { lines: true } },
    },
  });
  const ready = await db.purchaseOrder.findMany({
    where: { warehouseId: { in: scope.ids }, status: { in: ["EXPECTED", "PARTIALLY_RECEIVED"] } },
    orderBy: [{ expectedDate: { sort: "asc", nulls: "last" } }, { poNumber: "asc" }],
    take: 50,
    include: { supplier: { select: { name: true } }, warehouse: { select: { code: true } } },
  });
  const openPoIds = new Set(open.filter((g) => g.status === "RECEIVING").map((g) => g.purchaseOrderId));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHero title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      {canReceive && (
        <Card className="dash-rise bg-gradient-to-br from-brand-teal/[0.07] to-card [--i:1]">
          <CardContent className="pt-6">
            <form action={openReceivingByNumberAction} className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1 space-y-1.5">
                <label htmlFor="poNumber" className="text-sm leading-none font-medium">
                  {t("scanPo")}
                </label>
                <div className="relative">
                  <ScanLine className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <Input id="poNumber" name="poNumber" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder={t("scanPoPlaceholder")} className="pl-9 font-mono" />
                </div>
              </div>
              <Button type="submit" className="sm:w-auto">
                <PackageCheck aria-hidden />
                {t("openPo")}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:2]">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("inProgress")}</CardTitle>
        </CardHeader>
        {open.length === 0 ? (
          <EmptyState icon={PackageCheck} title={t("noneInProgress")} />
        ) : (
          <ul className="divide-y">
            {open.map((grn) => (
              <li key={grn.id}>
                <Link href={`/inbound/receiving/${grn.id}`} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-muted/50">
                  <span className="font-mono text-sm font-medium">{grn.grnNumber}</span>
                  <span className="text-sm text-muted-foreground">
                    {grn.purchaseOrder?.poNumber ?? grn.stockTransfer?.transferNumber} · {grn.supplier.name}
                    {multi && ` · ${grn.warehouse.code}`}
                  </span>
                  <span className="text-xs text-muted-foreground">{t("linesCount", { count: grn._count.lines })}</span>
                  <span className="ml-auto flex items-center gap-3">
                    <span className="text-xs text-muted-foreground">{formatDate(grn.createdAt, locale)}</span>
                    <StatusBadge status={grn.status} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("readyToReceive")}</CardTitle>
        </CardHeader>
        {ready.length === 0 ? (
          <EmptyState icon={PackageCheck} title={t("nothingExpected")} />
        ) : (
          <ul className="divide-y">
            {ready.map((po) => {
              const late = po.expectedDate ? daysUntil(po.expectedDate) : null;
              return (
                <li key={po.id} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                  <Link href={`/inbound/purchase-orders/${po.id}`} className="font-mono text-sm font-medium text-primary hover:underline">
                    {po.poNumber}
                  </Link>
                  <span className="text-sm text-muted-foreground">
                    {po.supplier.name}
                    {multi && ` · ${po.warehouse.code}`}
                  </span>
                  {po.expectedDate && (
                    <span className={late !== null && late < 0 ? "text-xs font-medium text-destructive" : "text-xs text-muted-foreground"}>
                      {formatDateOnlyDisplay(po.expectedDate, locale)}
                      {late !== null && late < 0 && ` (${tPo("overdueDays", { days: -late })})`}
                    </span>
                  )}
                  <StatusBadge status={po.status} />
                  {canReceive && (
                    <form action={startReceivingAction} className="ml-auto">
                      <input type="hidden" name="purchaseOrderId" value={po.id} />
                      <Button type="submit" size="sm" variant={openPoIds.has(po.id) ? "outline" : "default"}>
                        {openPoIds.has(po.id) ? t("continue") : t("start")}
                      </Button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
