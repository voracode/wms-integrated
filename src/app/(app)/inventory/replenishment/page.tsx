import { Check, ClipboardList, PackagePlus, X } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUSD } from "@/lib/currency";
import { formatDate } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { approveRequisitionAction, cancelRequisitionAction, draftRequisitionsAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("replenishment") };
}

export default async function ReplenishmentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const session = await requirePermission("inventory.replenishment.view");
  const [t, locale, scope] = await Promise.all([getTranslations("inventory.replenishment"), getLocale(), getWarehouseScope()]);
  const db = getDb();
  const multi = scope.ids.length > 1;

  // Inventory position = what can be sold now + what is already on order. At or below the reorder point → reorder.
  const settings = await db.skuWarehouseSetting.findMany({
    where: { warehouseId: { in: scope.ids }, isStocked: true, reorderPoint: { gt: 0 }, sku: { status: "ACTIVE" } },
    include: {
      sku: { select: { id: true, code: true, name: true, suppliers: { where: { isPreferred: true }, take: 1, include: { supplier: { select: { name: true } } } } } },
      warehouse: { select: { code: true } },
    },
  });
  const stock = await db.stockBalance.groupBy({
    by: ["warehouseId", "skuId"],
    where: { warehouseId: { in: scope.ids }, status: "AVAILABLE", skuId: { in: settings.map((s) => s.skuId) } },
    _sum: { qtyOnHand: true, qtyAllocated: true },
  });
  const onOrder = await db.purchaseOrderLine.findMany({
    where: { skuId: { in: settings.map((s) => s.skuId) }, purchaseOrder: { warehouseId: { in: scope.ids }, status: { in: ["EXPECTED", "PARTIALLY_RECEIVED"] } } },
    select: { skuId: true, qtyOrdered: true, qtyReceived: true, qtyCancelled: true, purchaseOrder: { select: { warehouseId: true } } },
  });

  // Indexed once: one lookup per setting instead of a scan of every stock group and PO line for each of them.
  const availableByKey = new Map(stock.map((s) => [`${s.warehouseId}:${s.skuId}`, s._sum.qtyOnHand ? s._sum.qtyOnHand.sub(s._sum.qtyAllocated ?? 0).toNumber() : 0]));
  const incomingByKey = new Map<string, number>();
  for (const l of onOrder) {
    const key = `${l.purchaseOrder.warehouseId}:${l.skuId}`;
    incomingByKey.set(key, (incomingByKey.get(key) ?? 0) + Math.max(0, l.qtyOrdered.sub(l.qtyReceived).sub(l.qtyCancelled).toNumber()));
  }
  const showCost = can(session.user.role, "valuation.view");
  const canApprove = can(session.user.role, "inventory.replenishment.approve");

  const suggestions = settings
    .map((setting) => {
      const key = `${setting.warehouseId}:${setting.skuId}`;
      const available = availableByKey.get(key) ?? 0;
      const incoming = incomingByKey.get(key) ?? 0;
      const position = available + incoming;
      const reorderPoint = setting.reorderPoint.toNumber();
      // Order up to the maximum when there is one, never less than the standard reorder quantity.
      const upTo = setting.maxStock ? setting.maxStock.toNumber() - position : 0;
      const quantity = Math.max(setting.reorderQty.toNumber(), upTo);
      return { setting, available, incoming, reorderPoint, quantity, due: position <= reorderPoint };
    })
    .filter((s) => s.due)
    .sort((a, b) => a.available - a.reorderPoint - (b.available - b.reorderPoint));

  const requisitions = await db.purchaseRequisition.findMany({
    where: { warehouseId: { in: scope.ids }, status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "SENT_TO_ERP"] } },
    orderBy: { createdAt: "desc" },
    take: 10,
    include: { supplier: { select: { name: true } }, warehouse: { select: { code: true } }, lines: { select: { qtySuggested: true, estimatedUnitCost: true } } },
  });

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <AutoRefresh seconds={60} />
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          <>
            {/* The banner is dark, so its buttons are the light secondary ones. */}
            {canApprove && (
              <form action={draftRequisitionsAction}>
                <Button type="submit" variant="secondary">
                  <ClipboardList aria-hidden />
                  {t("draftNow")}
                </Button>
              </form>
            )}
            {can(session.user.role, "inbound.po.manage") && (
              <Button asChild variant="secondary">
                <Link href="/inbound/purchase-orders/new">
                  <PackagePlus aria-hidden />
                  {t("newPo")}
                </Link>
              </Button>
            )}
          </>
        }
      />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("suggestions")}</CardTitle>
        </CardHeader>
        {suggestions.length === 0 ? (
          <EmptyState icon={PackagePlus} title={t("noneDue")} description={t("noneDueHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.sku")}</TableHead>
                {multi && <TableHead>{t("columns.warehouse")}</TableHead>}
                <TableHead className="text-right">{t("columns.available")}</TableHead>
                <TableHead className="text-right">{t("columns.onOrder")}</TableHead>
                <TableHead className="text-right">{t("columns.reorderPoint")}</TableHead>
                <TableHead className="text-right">{t("columns.suggested")}</TableHead>
                <TableHead>{t("columns.supplier")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {suggestions.map(({ setting, available, incoming, reorderPoint, quantity }) => (
                <TableRow key={setting.id}>
                  <TableCell>
                    <Link href={`/inventory/stock/${setting.sku.id}`} className="font-mono font-medium text-primary hover:underline">
                      {setting.sku.code}
                    </Link>
                    <span className="ml-2 text-muted-foreground">{setting.sku.name}</span>
                  </TableCell>
                  {multi && <TableCell className="font-mono text-xs">{setting.warehouse.code}</TableCell>}
                  <TableCell className={`tabular text-right font-medium ${available <= 0 ? "text-destructive" : "text-warning"}`}>{formatQuantity(available, locale)}</TableCell>
                  <TableCell className="tabular text-right text-muted-foreground">{formatQuantity(incoming, locale)}</TableCell>
                  <TableCell className="tabular text-right text-muted-foreground">{formatQuantity(reorderPoint, locale)}</TableCell>
                  <TableCell className="tabular text-right font-semibold">{formatQuantity(quantity, locale)}</TableCell>
                  <TableCell className="max-w-48 truncate text-sm">{setting.sku.suppliers[0]?.supplier.name ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {requisitions.length > 0 && (
        <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:2]">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("requisitions")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("requisitionsHint")}</p>
          </CardHeader>
          <ul className="divide-y">
            {requisitions.map((pr) => {
              const total = pr.lines.reduce((sum, l) => sum + l.qtySuggested.toNumber() * l.estimatedUnitCost.toNumber(), 0);
              return (
                <li key={pr.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm">
                  <span className="font-mono font-medium">{pr.prNumber}</span>
                  {multi && <span className="font-mono text-xs text-muted-foreground">{pr.warehouse.code}</span>}
                  <span className="text-muted-foreground">{pr.supplier?.name ?? "—"}</span>
                  <span className="text-xs text-muted-foreground">{t("lines", { count: pr.lines.length })}</span>
                  {showCost && <span className="tabular text-xs text-muted-foreground">{formatUSD(total)}</span>}
                  <span className="text-xs text-muted-foreground">{formatDate(pr.createdAt, locale)}</span>
                  <span className="ml-auto flex items-center gap-2">
                    {canApprove && (pr.status === "DRAFT" || pr.status === "PENDING_APPROVAL") && (
                      <>
                        <form action={approveRequisitionAction}>
                          <input type="hidden" name="id" value={pr.id} />
                          <Button type="submit" size="sm">
                            <Check aria-hidden />
                            {t("approve")}
                          </Button>
                        </form>
                        <form action={cancelRequisitionAction}>
                          <input type="hidden" name="id" value={pr.id} />
                          <Button type="submit" size="sm" variant="ghost" className="text-destructive hover:text-destructive">
                            <X aria-hidden />
                            {t("cancelRequisition")}
                          </Button>
                        </form>
                      </>
                    )}
                    <StatusBadge status={pr.status} />
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
