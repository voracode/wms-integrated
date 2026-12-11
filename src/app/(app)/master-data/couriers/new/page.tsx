import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/layout/page-header";
import { requirePermission } from "@/lib/rbac/guards";

import { createCourierAction } from "../actions";
import { CourierForm } from "../courier-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("couriers"))("new") };
}

export default async function NewCourierPage() {
  await requirePermission("masterdata.manage");
  const t = await getTranslations("couriers");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription")} back={{ href: "/master-data/couriers", label: t("title") }} />
      <CourierForm action={createCourierAction} />
    </div>
  );
}
