import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { getDb } from "@/lib/db";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { isUuid } from "@/lib/validation";

import { updateZoneAction } from "../../actions";
import { ZoneForm } from "../../zone-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("bins"))("zoneTitle") };
}

export default async function ZonePage({ params, searchParams }: Props) {
  const session = await requirePermission("masterdata.view");
  const [{ id }, raw, t] = await Promise.all([params, searchParams, getTranslations("bins")]);
  if (!isUuid(id)) notFound();

  const zone = await getDb().zone.findUnique({
    where: { id },
    include: { warehouse: { select: { id: true, code: true, name: true } }, _count: { select: { bins: true } } },
  });
  if (!zone || !hasWarehouseAccess(session.user, zone.warehouseId)) notFound();

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title={`${zone.code} — ${zone.name}`}
        description={`${zone.warehouse.code} · ${t("binCount", { count: zone._count.bins })}`}
        back={{ href: "/master-data/bins", label: t("title") }}
        actions={<StatusBadge status={zone.isActive ? "ACTIVE" : "INACTIVE"} />}
      />
      <Notice searchParams={raw} />
      <ZoneForm action={updateZoneAction} warehouse={zone.warehouse} zone={zone} readOnly={!can(session.user.role, "masterdata.manage")} />
    </div>
  );
}
