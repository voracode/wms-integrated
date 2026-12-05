import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { updateCourierAction } from "../actions";
import { CourierForm } from "../courier-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

async function load(idParam: string) {
  if (!isUuid(idParam)) notFound();
  const courier = await getDb().courier.findUnique({
    where: { id: idParam },
    include: { _count: { select: { shipments: true, manifests: true } } },
  });
  if (!courier) notFound();
  return courier;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requirePermission("masterdata.view");
  return { title: (await load((await params).id)).name };
}

export default async function CourierPage({ params, searchParams }: Props) {
  const session = await requirePermission("masterdata.view");
  const [{ id }, raw, t, locale] = await Promise.all([params, searchParams, getTranslations("couriers"), getLocale()]);
  const courier = await load(id);
  const canManage = can(session.user.role, "masterdata.manage");

  const stats = [
    { label: t("stats.shipments"), value: formatQuantity(courier._count.shipments, locale) },
    { label: t("stats.manifests"), value: formatQuantity(courier._count.manifests, locale) },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={courier.name}
        description={<span className="font-mono">{courier.code}</span>}
        back={{ href: "/master-data/couriers", label: t("title") }}
        actions={<StatusBadge status={courier.isActive ? "ACTIVE" : "INACTIVE"} />}
      />
      <Notice searchParams={raw} />

      <dl className="grid grid-cols-2 gap-3">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-xl border bg-card px-4 py-3">
            <dt className="text-xs text-muted-foreground">{stat.label}</dt>
            <dd className="tabular mt-1 text-xl font-semibold">{stat.value}</dd>
          </div>
        ))}
      </dl>

      <CourierForm action={updateCourierAction} courier={courier} readOnly={!canManage} />
    </div>
  );
}
