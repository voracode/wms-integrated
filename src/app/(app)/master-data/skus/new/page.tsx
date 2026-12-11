import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/layout/page-header";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { categoryUnitWhere } from "@/lib/unit-context";

import { createSkuAction } from "../actions";
import { SkuForm } from "../sku-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("skus"))("new") };
}

export default async function NewSkuPage() {
  await requirePermission("masterdata.manage");
  const t = await getTranslations("skus");
  const categories = await getDb().skuCategory.findMany({ where: { isActive: true, ...(await categoryUnitWhere()) }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription")} back={{ href: "/master-data/skus", label: t("title") }} />
      <SkuForm action={createSkuAction} categories={categories} />
    </div>
  );
}
