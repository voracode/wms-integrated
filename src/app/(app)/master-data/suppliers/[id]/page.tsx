import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUnitCost } from "@/lib/currency";
import { getDb } from "@/lib/db";
import { formatDate } from "@/lib/datetime";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { requireVisibleUnit } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { z } from "zod";

import { updateSupplierAction } from "../actions";
import { SupplierForm } from "../supplier-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

async function load(idParam: string) {
  if (!z.uuid().safeParse(idParam).success) notFound();
  const supplier = await getDb().supplier.findUnique({
    where: { id: idParam },
    include: {
      businessUnit: { select: { code: true, name: true } },
      skuLinks: { include: { sku: { select: { id: true, code: true, name: true } } }, orderBy: { sku: { code: "asc" } }, take: 50 },
    },
  });
  if (!supplier) notFound();
  await requireVisibleUnit(supplier.businessUnitId);
  return supplier;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const supplier = await load((await params).id);
  return { title: supplier.name };
}

export default async function SupplierPage({ params, searchParams }: Props) {
  const session = await requirePermission("masterdata.view");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("suppliers"), getLocale()]);
  const supplier = await load(id);
  const canManage = can(session.user.role, "masterdata.manage");
  const canSeePos = can(session.user.role, "inbound.view");
  // A supplier is shared across warehouses, its orders are not: only those of warehouses the user may see.
  const scope = await getWarehouseScope();
  const purchaseOrders = canSeePos
    ? await getDb().purchaseOrder.findMany({
        where: { supplierId: supplier.id, warehouseId: { in: scope.ids } },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, poNumber: true, status: true, orderDate: true, totalAmount: true },
      })
    : [];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={supplier.name}
        description={<span className="font-mono">{supplier.code}</span>}
        back={{ href: "/master-data/suppliers", label: t("title") }}
        actions={<StatusBadge status={supplier.isActive ? "ACTIVE" : "INACTIVE"} />}
      />
      <Notice searchParams={raw} />

      <SupplierForm action={updateSupplierAction} supplier={supplier} unit={supplier.businessUnit} readOnly={!canManage} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("linkedSkus")}</CardTitle>
        </CardHeader>
        <CardContent>
          {supplier.skuLinks.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noLinkedSkus")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.sku")}</TableHead>
                  <TableHead>{t("supplierSku")}</TableHead>
                  <TableHead className="text-right">{t("unitCost")}</TableHead>
                  <TableHead className="text-right">{t("leadTime")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {supplier.skuLinks.map((link) => (
                  <TableRow key={link.id}>
                    <TableCell>
                      <Link href={`/master-data/skus/${link.sku.id}`} className="font-mono font-medium text-primary hover:underline">
                        {link.sku.code}
                      </Link>
                      <span className="ml-2 text-muted-foreground">{link.sku.name}</span>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{link.supplierSku ?? "—"}</TableCell>
                    <TableCell className="tabular text-right">{formatUnitCost(link.unitCost)}</TableCell>
                    <TableCell className="tabular text-right">{link.leadTimeDays ?? supplier.leadTimeDays}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {canSeePos && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("recentOrders")}</CardTitle>
          </CardHeader>
          <CardContent>
            {purchaseOrders.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noOrders")}</p>
            ) : (
              <ul className="divide-y">
                {purchaseOrders.map((po) => (
                  <li key={po.id}>
                    <Link href={`/inbound/purchase-orders/${po.id}`} className="flex min-h-11 items-center gap-3 py-2 hover:bg-muted/50">
                      <span className="font-mono text-sm font-medium">{po.poNumber}</span>
                      <span className="text-xs text-muted-foreground">{formatDate(po.orderDate, locale)}</span>
                      <span className="ml-auto"><StatusBadge status={po.status} /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
