import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { ActionForm, Field, FieldCheckbox, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { createCountAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inventory.counts"))("new") };
}

export default async function NewCountPage() {
  await requirePermission("inventory.count.manage");
  const [t, f, scope] = await Promise.all([getTranslations("inventory.counts"), getTranslations("fields"), getWarehouseScope()]);

  if (!scope.current) {
    return (
      <div className="mx-auto max-w-xl space-y-4 pt-8 text-center">
        <p className="text-muted-foreground">{t("selectWarehouse")}</p>
        <Button asChild variant="outline">
          <Link href="/inventory/cycle-counts">{t("title")}</Link>
        </Button>
      </div>
    );
  }

  const zones = await getDb().zone.findMany({
    where: { warehouseId: scope.current.id, isActive: true, type: { in: ["STORAGE", "PICKING", "QUARANTINE", "DAMAGED"] } },
    orderBy: { code: "asc" },
    select: { id: true, code: true, name: true },
  });

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={t("new")} description={t("newDescription", { warehouse: scope.current.name })} back={{ href: "/inventory/cycle-counts", label: t("title") }} />
      <ActionForm action={createCountAction} hidden={{ warehouseId: scope.current.id }} cancelHref="/inventory/cycle-counts" submitLabel={t("create")}>
        <FormSection title={t("sections.what")}>
          <FieldSelect
            name="type"
            label={t("columns.type")}
            required
            defaultValue="CYCLE"
            options={(["CYCLE", "FULL", "SPOT"] as const).map((type) => ({ value: type, label: `${t(`types.${type}`)} — ${t(`typeHints.${type}`)}` }))}
            className="sm:col-span-2"
          />
          <FieldSelect name="zoneId" label={t("zone")} hint={t("zoneHint")} options={zones.map((z) => ({ value: z.id, label: `${z.code} — ${z.name}` }))} emptyLabel={t("wholeWarehouse")} />
          <Field name="scheduledFor" type="date" label={t("scheduledFor")} />
          <FieldTextarea name="bins" label={t("spotBins")} hint={t("spotBinsHint")} rows={2} className="sm:col-span-2" />
        </FormSection>
        <FormSection title={t("sections.how")}>
          <FieldCheckbox name="isBlind" label={t("blindLabel")} hint={t("blindHint")} defaultChecked className="sm:col-span-2" />
          <FieldTextarea name="notes" label={f("notes")} rows={2} className="sm:col-span-2" />
        </FormSection>
      </ActionForm>
    </div>
  );
}
