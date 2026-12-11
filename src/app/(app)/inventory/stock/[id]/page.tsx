import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { AutoRefresh } from "@/components/shell/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { daysUntil, formatDateOnlyDisplay, formatDateTime, todayInDili } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { loadAllocatableBalances, rankCandidates } from "@/lib/inventory/allocation";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";
import { requireVisibleUnit } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inventory.stock"))("title") };
}

export default async function SkuStockPage({ params }: Props) {
  const session = await requirePermission("inventory.view");
  const [{ id }, t, tMovement, locale, scope] = await Promise.all([params, getTranslations("inventory.stock"), getTranslations("movement"), getLocale(), getWarehouseScope()]);
  if (!isUuid(id)) notFound();

  const db = getDb();
  const sku = await db.sku.findUnique({ where: { id }, select: { id: true, code: true, name: true, baseUom: true, allocationStrategy: true, costingMethod: true, minRemainingShelfLifeDays: true, businessUnitId: true } });
  if (!sku) notFound();
  await requireVisibleUnit(sku.businessUnitId);

  const balances = await db.stockBalance.findMany({
    where: { skuId: id, warehouseId: { in: scope.ids }, qtyOnHand: { gt: 0 } },
    include: {
      bin: { select: { code: true, zone: { select: { type: true } } } },
      batch: { select: { batchNo: true, isDefault: true, expiryDate: true, status: true } },
      warehouse: { select: { code: true } },
    },
    orderBy: [{ warehouse: { code: "asc" } }, { bin: { code: "asc" } }],
  });

  const today = todayInDili();
  const multi = scope.ids.length > 1;

  // The order in which this SKU would be picked right now, per warehouse (a read-only preview: no locks, no writes).
  const previews: { code: string; rows: { binCode: string; batchNo: string; expiry: Date | null; available: number }[] }[] = [];
  for (const warehouseId of scope.ids) {
    const candidates = await loadAllocatableBalances(db, warehouseId, id, { lock: false });
    const ranked = rankCandidates(candidates, { strategy: sku.allocationStrategy, today, minShelfLifeDays: sku.minRemainingShelfLifeDays });
    if (ranked.length === 0) continue;
    const code = scope.available.find((w) => w.id === warehouseId)?.code ?? "";
    previews.push({ code, rows: ranked.slice(0, 8).map((c) => ({ binCode: c.binCode ?? "", batchNo: c.batchNo ?? "", expiry: c.expiryDate, available: c.available })) });
  }

  const canLedger = can(session.user.role, "inventory.ledger.view");
  const recent = canLedger
    ? await db.stockLedger.findMany({
        where: { skuId: id, warehouseId: { in: scope.ids } },
        orderBy: { seq: "desc" },
        take: 10,
        include: { bin: { select: { code: true } } },
      })
    : [];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <AutoRefresh seconds={30} />
      <PageHeader
        title={<span className="font-mono">{sku.code}</span>}
        description={sku.name}
        back={{ href: "/inventory", label: t("back") }}
        actions={<Badge variant="outline">{t(`strategy.${sku.allocationStrategy}`)}</Badge>}
      />

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{t("balances")}</CardTitle>
        </CardHeader>
        {balances.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">{t("noStock")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {multi && <TableHead>{t("columns.warehouse")}</TableHead>}
                <TableHead>{t("columns.bin")}</TableHead>
                <TableHead>{t("columns.batch")}</TableHead>
                <TableHead>{t("columns.expiry")}</TableHead>
                <TableHead>{t("columns.status")}</TableHead>
                <TableHead className="text-right">{t("columns.onHand")}</TableHead>
                <TableHead className="text-right">{t("columns.allocated")}</TableHead>
                <TableHead className="text-right">{t("columns.available")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {balances.map((b) => {
                const left = b.batch.expiryDate ? daysUntil(b.batch.expiryDate) : null;
                return (
                  <TableRow key={b.id}>
                    {multi && <TableCell className="font-mono text-xs">{b.warehouse.code}</TableCell>}
                    <TableCell className="font-mono font-medium">{b.bin.code}</TableCell>
                    <TableCell className="font-mono text-xs">{b.batch.isDefault ? "—" : b.batch.batchNo}</TableCell>
                    <TableCell>
                      {b.batch.expiryDate ? (
                        <span className={left !== null && left < 0 ? "font-medium text-destructive" : left !== null && left <= 30 ? "font-medium text-warning" : undefined}>
                          {formatDateOnlyDisplay(b.batch.expiryDate, locale)}
                        </span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={b.status} />
                    </TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(b.qtyOnHand.toString(), locale)}</TableCell>
                    <TableCell className="tabular text-right text-muted-foreground">{formatQuantity(b.qtyAllocated.toString(), locale)}</TableCell>
                    <TableCell className="tabular text-right font-medium">{b.status === "AVAILABLE" ? formatQuantity(b.qtyOnHand.sub(b.qtyAllocated).toString(), locale) : "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      {previews.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("pickOrder")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t(`pickOrderHint.${sku.allocationStrategy}`)}</p>
          </CardHeader>
          <CardContent className="space-y-4">
            {previews.map((preview) => (
              <div key={preview.code}>
                {multi && <p className="mb-1.5 font-mono text-xs font-semibold text-muted-foreground">{preview.code}</p>}
                <ol className="space-y-1.5">
                  {preview.rows.map((row, index) => (
                    <li key={`${row.binCode}-${row.batchNo}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-2 text-sm">
                      <span className="grid size-6 place-items-center rounded-full bg-brand-teal/15 text-xs font-semibold text-brand-teal">{index + 1}</span>
                      <span className="font-mono font-medium">{row.binCode}</span>
                      <span className="font-mono text-xs text-muted-foreground">{row.batchNo === "DEFAULT" ? "—" : row.batchNo}</span>
                      <span className="text-xs text-muted-foreground">{row.expiry ? formatDateOnlyDisplay(row.expiry, locale) : t("noExpiry")}</span>
                      <span className="tabular ml-auto font-medium">{formatQuantity(row.available, locale)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {canLedger && recent.length > 0 && (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="flex flex-row items-center justify-between border-b py-4">
            <CardTitle className="text-base">{t("recentMovements")}</CardTitle>
            <Link href={`/inventory/ledger?q=${encodeURIComponent(sku.code)}`} className="text-sm font-medium text-primary hover:underline">
              {t("fullLedger")}
            </Link>
          </CardHeader>
          <ul className="divide-y">
            {recent.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm">
                <span className="text-xs text-muted-foreground">{formatDateTime(row.occurredAt, locale)}</span>
                <span className="font-medium">{tMovement(row.movementType)}</span>
                <span className="font-mono text-xs">{row.bin?.code ?? "—"}</span>
                <span className="font-mono text-xs text-muted-foreground">{row.referenceNo ?? ""}</span>
                <span className={`tabular ml-auto font-semibold ${row.qtyChange.isNegative() ? "text-destructive" : "text-success"}`}>
                  {row.qtyChange.isPositive() ? "+" : ""}
                  {formatQuantity(row.qtyChange.toString(), locale)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
