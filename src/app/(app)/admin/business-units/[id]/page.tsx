import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

import { updateBusinessUnitAction } from "../actions";
import { UnitForm } from "../unit-form";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Only a group administrator edits a unit; anyone else gets the page that does not exist. */
async function load(id: string) {
  const session = await requirePermission("settings.manage");
  if (!session.user.allBusinessUnits || !isUuid(id)) notFound();
  const unit = await getDb().businessUnit.findUnique({ where: { id } });
  if (!unit) notFound();
  return unit;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await load((await params).id)).name };
}

export default async function BusinessUnitPage({ params, searchParams }: Props) {
  const [{ id }, raw, t] = await Promise.all([params, searchParams, getTranslations("adminUnits")]);
  const unit = await load(id);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={`${unit.code} — ${unit.name}`} description={unit.legalName} back={{ href: "/admin/business-units", label: t("title") }} />
      <Notice searchParams={raw} />
      <UnitForm action={updateBusinessUnitAction} unit={unit} />
    </div>
  );
}
