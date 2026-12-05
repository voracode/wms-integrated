import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { createBinAction } from "../actions";
import { BinForm } from "../bin-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("bins"))("new") };
}

export default async function NewBinPage() {
  await requirePermission("masterdata.manage");
  const [t, scope] = await Promise.all([getTranslations("bins"), getWarehouseScope()]);

  // Bins are created inside ONE warehouse: the one selected in the top bar.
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

  const zones = await getDb().zone.findMany({ where: { warehouseId: scope.current.id, isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription", { warehouse: scope.current.name })} back={{ href: "/master-data/bins", label: t("title") }} />
      <BinForm action={createBinAction} warehouse={scope.current} zones={zones} />
    </div>
  );
}
