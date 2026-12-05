import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/layout/page-header";
import { requirePermission } from "@/lib/rbac/guards";

import { createSupplierAction } from "../actions";
import { SupplierForm } from "../supplier-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("suppliers"))("new") };
}

export default async function NewSupplierPage() {
  await requirePermission("masterdata.manage");
  const t = await getTranslations("suppliers");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription")} back={{ href: "/master-data/suppliers", label: t("title") }} />
      <SupplierForm action={createSupplierAction} />
    </div>
  );
}
