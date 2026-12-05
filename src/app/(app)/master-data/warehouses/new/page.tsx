import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/layout/page-header";
import { requirePermission } from "@/lib/rbac/guards";

import { createWarehouseAction } from "../actions";
import { WarehouseForm } from "../warehouse-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("warehouses"))("new") };
}

export default async function NewWarehousePage() {
  await requirePermission("warehouses.manage");
  const t = await getTranslations("warehouses");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription")} back={{ href: "/master-data/warehouses", label: t("title") }} />
      <WarehouseForm action={createWarehouseAction} />
    </div>
  );
}
