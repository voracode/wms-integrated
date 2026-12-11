import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import type { FormState } from "@/lib/form-state";
import { BIN_STATUSES, SIZES } from "@/lib/master-data/schemas";

interface BinDefaults {
  id?: string;
  zoneId?: string;
  code?: string;
  barcode?: string | null;
  aisle?: string | null;
  rack?: string | null;
  level?: string | null;
  position?: string | null;
  pickSequence?: number;
  sizeClass?: string;
  maxWeightKg?: { toString(): string } | null;
  maxVolumeM3?: { toString(): string } | null;
  maxUnits?: { toString(): string } | null;
  isPickFace?: boolean;
  allowMixedSku?: boolean;
  status?: string;
}

export async function BinForm({
  action,
  warehouse,
  zones,
  bin,
  readOnly,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  warehouse: { id: string; code: string };
  zones: { id: string; code: string; name: string }[];
  bin?: BinDefaults;
  readOnly?: boolean;
}) {
  const [t, f, tSize, tStatus] = await Promise.all([
    getTranslations("bins"),
    getTranslations("fields"),
    getTranslations("sizeClass"),
    getTranslations("status"),
  ]);
  const editing = !!bin?.id;
  const num = (value?: { toString(): string } | null) => (value == null ? undefined : value.toString());

  return (
    <ActionForm
      action={action}
      hidden={{ warehouseId: warehouse.id, ...(bin?.id ? { id: bin.id } : {}) }}
      cancelHref="/master-data/bins"
      submitLabel={editing ? undefined : t("create")}
      readOnly={readOnly}
    >
      <FormSection title={t("sections.location")}>
        <FieldSelect name="zoneId" label={f("zone")} required defaultValue={bin?.zoneId} options={zones.map((z) => ({ value: z.id, label: `${z.code} — ${z.name}` }))} emptyLabel={t("chooseZone")} />
        <Field name="code" label={f("code")} required defaultValue={bin?.code} readOnly={editing} maxLength={30} hint={editing ? f("codeLocked") : t("codeHint")} autoFocus={!editing} />
        <Field name="barcode" label={t("barcode")} defaultValue={bin?.barcode} maxLength={60} hint={t("barcodeHint", { example: `BIN-${warehouse.code}-A-01-1` })} />
        <FieldSelect name="status" label={f("status")} required defaultValue={bin?.status ?? "ACTIVE"} options={BIN_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))} />
        <Field name="aisle" label={t("aisle")} defaultValue={bin?.aisle} maxLength={10} />
        <Field name="rack" label={t("rack")} defaultValue={bin?.rack} maxLength={10} />
        <Field name="level" label={t("level")} defaultValue={bin?.level} maxLength={10} />
        <Field name="position" label={t("position")} defaultValue={bin?.position} maxLength={10} />
      </FormSection>

      <FormSection title={t("sections.picking")} description={t("sections.pickingHint")}>
        <Field name="pickSequence" type="number" inputMode="numeric" min={0} label={t("pickSequence")} required defaultValue={bin?.pickSequence ?? 0} hint={t("pickSequenceHint")} />
        <FieldSelect name="sizeClass" label={t("sizeClass")} required defaultValue={bin?.sizeClass ?? "MEDIUM"} options={SIZES.map((s) => ({ value: s, label: tSize(s) }))} />
        <FieldCheckbox name="isPickFace" label={t("pickFace")} hint={t("pickFaceHint")} defaultChecked={bin?.isPickFace ?? false} />
        <FieldCheckbox name="allowMixedSku" label={t("mixedSku")} hint={t("mixedSkuHint")} defaultChecked={bin?.allowMixedSku ?? true} />
      </FormSection>

      <FormSection title={t("sections.capacity")} description={t("sections.capacityHint")} columns={3}>
        <Field name="maxWeightKg" type="number" inputMode="decimal" step="any" min={0} label={t("maxWeight")} defaultValue={num(bin?.maxWeightKg)} />
        <Field name="maxVolumeM3" type="number" inputMode="decimal" step="any" min={0} label={t("maxVolume")} defaultValue={num(bin?.maxVolumeM3)} />
        <Field name="maxUnits" type="number" inputMode="decimal" step="any" min={0} label={t("maxUnits")} defaultValue={num(bin?.maxUnits)} />
      </FormSection>
    </ActionForm>
  );
}
