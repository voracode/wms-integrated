import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { formatDateOnlyDisplay } from "@/lib/datetime";
import { formatQuantity } from "@/lib/format";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { updateBinAction } from "../actions";
import { BinForm } from "../bin-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

async function load(id: string, user: Parameters<typeof hasWarehouseAccess>[0]) {
  if (!isUuid(id)) notFound();
  const bin = await getDb().bin.findUnique({
    where: { id },
    include: {
      warehouse: { select: { id: true, code: true, name: true } },
      balances: {
        where: { qtyOnHand: { gt: 0 } },
        include: { sku: { select: { code: true, name: true } }, batch: { select: { batchNo: true, expiryDate: true, isDefault: true } } },
        orderBy: [{ sku: { code: "asc" } }, { status: "asc" }],
      },
    },
  });
  // A bin in a warehouse the user cannot access does not exist as far as they know.
  if (!bin || !hasWarehouseAccess(user, bin.warehouseId)) notFound();
  return bin;
}

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("bins"))("detailTitle") };
}

export default async function BinPage({ params, searchParams }: Props) {
  const session = await requirePermission("masterdata.view");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("bins"), getLocale()]);
  const bin = await load(id, session.user);
  const zones = await getDb().zone.findMany({ where: { warehouseId: bin.warehouseId }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } });
  const canManage = can(session.user.role, "masterdata.manage");

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={<span className="font-mono">{bin.code}</span>}
        description={`${bin.warehouse.code} · ${bin.warehouse.name}`}
        back={{ href: "/master-data/bins", label: t("title") }}
        actions={<StatusBadge status={bin.status} />}
      />
      <Notice searchParams={raw} />

      <BinForm action={updateBinAction} warehouse={bin.warehouse} zones={zones} bin={bin} readOnly={!canManage} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("contents")}</CardTitle>
        </CardHeader>
        <CardContent>
          {bin.balances.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("emptyBin")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.sku")}</TableHead>
                  <TableHead>{t("columns.batch")}</TableHead>
                  <TableHead>{t("columns.stockStatus")}</TableHead>
                  <TableHead className="text-right">{t("columns.units")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bin.balances.map((balance) => (
                  <TableRow key={balance.id}>
                    <TableCell>
                      <span className="font-mono font-medium">{balance.sku.code}</span>
                      <span className="ml-2 text-muted-foreground">{balance.sku.name}</span>
                    </TableCell>
                    <TableCell className="text-xs">
                      {balance.batch.isDefault ? "—" : balance.batch.batchNo}
                      {balance.batch.expiryDate && <span className="ml-1.5 text-muted-foreground">({formatDateOnlyDisplay(balance.batch.expiryDate, locale)})</span>}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={balance.status} />
                    </TableCell>
                    <TableCell className="tabular text-right">{formatQuantity(balance.qtyOnHand.toString(), locale)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
