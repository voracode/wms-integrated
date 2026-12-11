import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/layout/page-header";
import { requirePermission } from "@/lib/rbac/guards";

import { createBusinessUnitAction } from "../actions";
import { UnitForm } from "../unit-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminUnits"))("new") };
}

export default async function NewBusinessUnitPage() {
  const session = await requirePermission("settings.manage");
  if (!session.user.allBusinessUnits) notFound();
  const t = await getTranslations("adminUnits");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription")} back={{ href: "/admin/business-units", label: t("title") }} />
      <UnitForm action={createBusinessUnitAction} />
    </div>
  );
}
