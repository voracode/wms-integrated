import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { ActionForm, Field, FieldCheckbox, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getDb } from "@/lib/db";
import { SIZES } from "@/lib/master-data/schemas";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { generateBinsAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("bins"))("generate") };
}

export default async function GenerateBinsPage() {
  await requirePermission("masterdata.manage");
  const [t, f, tSize, scope] = await Promise.all([
    getTranslations("bins"),
    getTranslations("fields"),
    getTranslations("sizeClass"),
    getWarehouseScope(),
  ]);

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

  const zones = await getDb().zone.findMany({
    where: { warehouseId: scope.current.id, isActive: true, type: { in: ["STORAGE", "PICKING"] } },
    orderBy: { code: "asc" },
    select: { id: true, code: true, name: true },
  });

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={t("generate")} description={t("generateDescription", { warehouse: scope.current.name })} back={{ href: "/master-data/bins", label: t("title") }} />
      <ActionForm action={generateBinsAction} hidden={{ warehouseId: scope.current.id }} cancelHref="/master-data/bins" submitLabel={t("generateSubmit")}>
        <FormSection title={t("sections.generator")} description={t("generatorHint")}>
          <FieldSelect name="zoneId" label={f("zone")} required options={zones.map((z) => ({ value: z.id, label: `${z.code} — ${z.name}` }))} emptyLabel={t("chooseZone")} />
          <Field name="aisle" label={t("aisle")} required defaultValue="A" maxLength={10} hint={t("aisleHint")} className="[&_input]:uppercase" />
          <Field name="rackFrom" type="number" inputMode="numeric" min={1} max={99} label={t("rackFrom")} required defaultValue={1} />
          <Field name="rackTo" type="number" inputMode="numeric" min={1} max={99} label={t("rackTo")} required defaultValue={4} />
          <Field name="levelFrom" type="number" inputMode="numeric" min={1} max={9} label={t("levelFrom")} required defaultValue={1} />
          <Field name="levelTo" type="number" inputMode="numeric" min={1} max={9} label={t("levelTo")} required defaultValue={3} />
          <FieldSelect name="sizeClass" label={t("sizeClass")} required defaultValue="MEDIUM" options={SIZES.map((s) => ({ value: s, label: tSize(s) }))} />
        </FormSection>
        <FormSection title={t("sections.routeOptions")} description={t("sections.routeOptionsHint")}>
          <Field name="startSequence" type="number" inputMode="numeric" min={0} label={t("startSequence")} required defaultValue={10} />
          <Field name="sequenceStep" type="number" inputMode="numeric" min={1} label={t("sequenceStep")} required defaultValue={10} />
          <FieldCheckbox name="reverseDirection" label={t("reverseDirection")} hint={t("reverseDirectionHint")} />
          <FieldCheckbox name="pickFaceLevel1" label={t("pickFaceLevel1")} hint={t("pickFaceLevel1Hint")} defaultChecked />
        </FormSection>
      </ActionForm>
    </div>
  );
}
