import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { createZoneAction } from "../../actions";
import { ZoneForm } from "../../zone-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("bins"))("newZone") };
}

export default async function NewZonePage() {
  await requirePermission("masterdata.manage");
  const [t, scope] = await Promise.all([getTranslations("bins"), getWarehouseScope()]);

  if (!scope.current) {
    return (
      <div className="mx-auto max-w-xl space-y-4 pt-8 text-center">
        <p className="text-muted-foreground">{t("selectWarehouse")}</p>
        <Button asChild variant="outline">
          <Link href="/master-data/bins">{t("title")}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={t("newZone")} description={t("newZoneDescription", { warehouse: scope.current.name })} back={{ href: "/master-data/bins", label: t("title") }} />
      <ZoneForm action={createZoneAction} warehouse={scope.current} />
    </div>
  );
}
