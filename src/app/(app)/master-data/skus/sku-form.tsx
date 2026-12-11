import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { UnitField } from "@/components/forms/unit-field";
import type { FormState } from "@/lib/form-state";
import { COSTING, SIZES, SKU_STATUSES, STRATEGIES, TEMPERATURES, TRACKING } from "@/lib/master-data/schemas";

type Dec = { toString(): string } | null | undefined;

export interface SkuDefaults {
  id?: string;
  code?: string;
  name?: string;
  description?: string | null;
  categoryId?: string;
  brand?: string | null;
  baseUom?: string;
  unitsPerCase?: number | null;
  trackingType?: string;
  hasExpiry?: boolean;
  shelfLifeDays?: number | null;
  minRemainingShelfLifeDays?: number | null;
  allocationStrategy?: string;
  costingMethod?: string;
  standardCost?: Dec;
  listPrice?: Dec;
  weightKg?: Dec;
  lengthCm?: Dec;
  widthCm?: Dec;
  heightCm?: Dec;
  temperatureClass?: string;
  sizeClass?: string;
  isHazmat?: boolean;
  status?: string;
  externalId?: string | null;
}

const text = (value: Dec | string | number) => (value == null ? undefined : String(value));

export async function SkuForm({
  action,
  categories,
  sku,
  unit,
  readOnly,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  categories: { id: string; code: string; name: string }[];
  sku?: SkuDefaults;
  /** The unit of the SKU being edited; left out when creating (the unit then comes from the switcher). */
  unit?: { code: string; name: string };
  readOnly?: boolean;
}) {
  const [t, f, tTrack, tCost, tTemp, tSize, tStatus] = await Promise.all([
    getTranslations("skus"),
    getTranslations("fields"),
    getTranslations("tracking"),
    getTranslations("costing"),
    getTranslations("temperature"),
    getTranslations("sizeClass"),
    getTranslations("status"),
  ]);
  const editing = !!sku?.id;
  const dec = (name: string, label: string, value: Dec, extra: { step?: string; hint?: string } = {}) => (
    <Field name={name} type="number" inputMode="decimal" step={extra.step ?? "any"} min={0} label={label} defaultValue={text(value)} hint={extra.hint} />
  );

  return (
    <ActionForm
      action={action}
      hidden={sku?.id ? { id: sku.id } : undefined}
      cancelHref="/master-data/skus"
      submitLabel={editing ? undefined : t("create")}
      readOnly={readOnly}
    >
      <FormSection title={t("sections.identity")}>
        <UnitField locked={unit} className="sm:col-span-2" />
        <Field name="code" label={f("code")} required defaultValue={sku?.code} readOnly={editing} maxLength={40} hint={editing ? f("codeLocked") : f("codeHint")} autoFocus={!editing} />
        <Field name="name" label={f("name")} required defaultValue={sku?.name} maxLength={160} />
        <FieldSelect name="categoryId" label={f("category")} required defaultValue={sku?.categoryId} options={categories.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }))} emptyLabel={t("chooseCategory")} />
        <Field name="brand" label={f("brand")} defaultValue={sku?.brand} maxLength={80} />
        <Field name="baseUom" label={t("baseUom")} required defaultValue={sku?.baseUom ?? "EA"} maxLength={10} hint={t("baseUomHint")} className="[&_input]:uppercase" />
        <Field name="unitsPerCase" type="number" inputMode="numeric" min={1} label={t("unitsPerCase")} defaultValue={text(sku?.unitsPerCase)} />
        <FieldSelect name="status" label={f("status")} required defaultValue={sku?.status ?? "ACTIVE"} options={SKU_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))} />
        <Field name="externalId" label={t("externalId")} defaultValue={sku?.externalId} maxLength={60} hint={t("externalIdHint")} />
        <FieldTextarea name="description" label={f("description")} defaultValue={sku?.description} rows={3} className="sm:col-span-2" />
        {!editing && <Field name="barcode" label={t("firstBarcode")} maxLength={60} hint={t("firstBarcodeHint")} inputMode="numeric" className="sm:col-span-2" />}
      </FormSection>

      <FormSection title={t("sections.tracking")} description={t("sections.trackingHint")}>
        <FieldSelect name="trackingType" label={t("tracking")} required defaultValue={sku?.trackingType ?? "NONE"} options={TRACKING.map((v) => ({ value: v, label: tTrack(v) }))} hint={editing ? t("trackingLockedHint") : undefined} />
        <FieldSelect name="allocationStrategy" label={t("allocation")} required defaultValue={sku?.allocationStrategy ?? "FIFO"} options={STRATEGIES.map((v) => ({ value: v, label: tCost(v) }))} hint={t("allocationHint")} />
        <FieldCheckbox name="hasExpiry" label={t("hasExpiry")} hint={t("hasExpiryHint")} defaultChecked={sku?.hasExpiry ?? false} className="sm:col-span-2" />
        <Field name="shelfLifeDays" type="number" inputMode="numeric" min={1} label={t("shelfLife")} defaultValue={text(sku?.shelfLifeDays)} hint={t("shelfLifeHint")} />
        <Field name="minRemainingShelfLifeDays" type="number" inputMode="numeric" min={0} label={t("minRemaining")} defaultValue={text(sku?.minRemainingShelfLifeDays)} hint={t("minRemainingHint")} />
      </FormSection>

      <FormSection title={t("sections.costing")}>
        <FieldSelect name="costingMethod" label={t("costing")} required defaultValue={sku?.costingMethod ?? "MOVING_AVERAGE"} options={COSTING.map((v) => ({ value: v, label: tCost(v) }))} />
        <span className="hidden sm:block" />
        <Field name="standardCost" type="number" inputMode="decimal" step="0.0001" min={0} label={t("standardCost")} required defaultValue={text(sku?.standardCost) ?? "0"} hint={t("standardCostHint")} />
        <Field name="listPrice" type="number" inputMode="decimal" step="0.01" min={0} label={t("listPrice")} required defaultValue={text(sku?.listPrice) ?? "0"} />
      </FormSection>

      <FormSection title={t("sections.handling")} description={t("sections.handlingHint")} columns={3}>
        <FieldSelect name="temperatureClass" label={t("temperature")} required defaultValue={sku?.temperatureClass ?? "AMBIENT"} options={TEMPERATURES.map((v) => ({ value: v, label: tTemp(v) }))} />
        <FieldSelect name="sizeClass" label={t("sizeClass")} required defaultValue={sku?.sizeClass ?? "SMALL"} options={SIZES.map((v) => ({ value: v, label: tSize(v) }))} />
        <FieldCheckbox name="isHazmat" label={t("hazmat")} defaultChecked={sku?.isHazmat ?? false} />
        {dec("weightKg", t("weight"), sku?.weightKg)}
        {dec("lengthCm", t("length"), sku?.lengthCm)}
        {dec("widthCm", t("width"), sku?.widthCm)}
        {dec("heightCm", t("height"), sku?.heightCm)}
      </FormSection>
    </ActionForm>
  );
}
