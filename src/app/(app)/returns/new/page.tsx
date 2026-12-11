import { ArrowRight, PackageSearch, Search } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDate } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { RmaReason, type Prisma } from "@/generated/prisma/client";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { isUuid } from "@/lib/validation";

import { loadReturnableLines, RETURNABLE_ORDER_STATUSES } from "../returnable";

import { ReturnForm } from "./return-form";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const BASE = "/returns";
const MAX_RESULTS = 20;

const first = (value: string | string[] | undefined): string => (Array.isArray(value) ? (value[0] ?? "") : (value ?? ""));

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("returns"))("new.title") };
}

export default async function NewReturnPage({ searchParams }: Props) {
  const session = await requirePermission("rma.intake");
  const raw = await searchParams;
  const [t, tReason, tErrors, locale, scope] = await Promise.all([
    getTranslations("returns"),
    getTranslations("rmaReason"),
    getTranslations("errors"),
    getLocale(),
    getWarehouseScope(),
  ]);
  const db = getDb();
  const orderParam = first(raw.order).trim();
  const q = first(raw.q).trim().slice(0, 100);

  const header = <PageHeader title={t("new.title")} description={t("new.description")} back={{ href: BASE, label: t("title") }} />;

  // Step 2: an order was chosen. Show what can come back from it.
  if (orderParam) {
    if (!isUuid(orderParam)) notFound();
    const order = await db.salesOrder.findUnique({
      where: { id: orderParam },
      select: {
        id: true, orderNumber: true, status: true, warehouseId: true, shippedAt: true,
        customerName: true, customerEmail: true, customerPhone: true,
      },
    });
    if (!order || !hasWarehouseAccess(session.user, order.warehouseId)) notFound();

    const returnable = (RETURNABLE_ORDER_STATUSES as readonly string[]).includes(order.status);
    const lines = returnable ? await loadReturnableLines(db, order.id) : [];

    return (
      <div className="mx-auto max-w-4xl space-y-6">
        {header}
        <Notice searchParams={raw} />

        <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">{t("columns.order")}</dt>
            <dd className="mt-0.5 text-sm font-medium">
              <Link href={`/outbound/orders/${order.id}`} className="font-mono text-primary hover:underline">
                {order.orderNumber}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("facts.customer")}</dt>
            <dd className="mt-0.5 text-sm font-medium">{order.customerName}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("new.shippedOn")}</dt>
            <dd className="mt-0.5 text-sm font-medium">{order.shippedAt ? formatDate(order.shippedAt, locale) : "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("new.orderStatus")}</dt>
            <dd className="mt-0.5">
              <StatusBadge status={order.status} />
            </dd>
          </div>
        </dl>

        {!returnable ? (
          <div role="alert" className="rounded-xl border border-warning/35 bg-warning/10 p-5 text-sm text-warning">
            {tErrors("rmaOrderNotShipped")}
          </div>
        ) : lines.length === 0 ? (
          <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">{t("new.noShippedLines")}</p>
        ) : (
          <ReturnForm
            orderId={order.id}
            lines={lines}
            reasons={Object.values(RmaReason).map((reason) => ({ value: reason, label: tReason(reason) }))}
            customer={{ name: order.customerName, email: order.customerEmail ?? "", phone: order.customerPhone ?? "" }}
            locale={locale}
          />
        )}

        <Button asChild variant="ghost">
          <Link href={BASE + "/new"}>{t("new.otherOrder")}</Link>
        </Button>
      </div>
    );
  }

  // Step 1: find the shipped order the goods came from.
  const like = { contains: q, mode: "insensitive" as const };
  const where: Prisma.SalesOrderWhereInput = {
    warehouseId: { in: scope.ids },
    status: { in: [...RETURNABLE_ORDER_STATUSES] },
    ...(q ? { OR: [{ orderNumber: like }, { externalOrderId: like }, { customerName: like }] } : {}),
  };
  const orders = await db.salesOrder.findMany({
    where,
    orderBy: [{ shippedAt: { sort: "desc", nulls: "last" } }, { orderNumber: "desc" }],
    take: MAX_RESULTS,
    select: { id: true, orderNumber: true, externalOrderId: true, customerName: true, status: true, shippedAt: true, warehouse: { select: { code: true } } },
  });
  const multi = scope.ids.length > 1;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {header}
      <Notice searchParams={raw} />

      <form action={`${BASE}/new`} method="get" role="search" className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
        <div className="min-w-64 flex-1 space-y-1.5 sm:max-w-md">
          <label htmlFor="order-search" className="text-sm leading-none font-medium">
            {t("new.findOrder")}
          </label>
          <Input id="order-search" name="q" type="search" defaultValue={q} maxLength={100} autoComplete="off" placeholder={t("new.findPlaceholder")} />
        </div>
        <Button type="submit">
          <Search aria-hidden />
          {t("new.search")}
        </Button>
      </form>

      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="border-b py-4">
          <CardTitle className="text-base">{q ? t("new.resultsTitle") : t("new.recentTitle")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("new.resultsHint")}</p>
        </CardHeader>
        {orders.length === 0 ? (
          <EmptyState icon={PackageSearch} title={q ? t("new.noOrders") : t("new.noShipped")} description={q ? t("new.noOrdersHint") : undefined} />
        ) : (
          <ul className="divide-y">
            {orders.map((order) => (
              <li key={order.id}>
                <Link href={`${BASE}/new?order=${order.id}`} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-muted/50">
                  <span className="font-mono text-sm font-medium text-primary">{order.orderNumber}</span>
                  {multi && <span className="font-mono text-[11px] text-muted-foreground">{order.warehouse.code}</span>}
                  <span className="min-w-0 truncate text-sm">{order.customerName}</span>
                  <span className="font-mono text-xs text-muted-foreground">{order.externalOrderId}</span>
                  <StatusBadge status={order.status} />
                  <span className="text-xs text-muted-foreground">{order.shippedAt ? formatDate(order.shippedAt, locale) : "—"}</span>
                  <span className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-primary">
                    {t("new.select")}
                    <ArrowRight className="size-4" aria-hidden />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
