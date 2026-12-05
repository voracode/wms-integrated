import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import type { FormState } from "@/lib/form-state";
import { TEMPERATURES, ZONE_TYPES } from "@/lib/master-data/schemas";

export async function ZoneForm({
  action,
  warehouse,
  zone,
  readOnly,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  warehouse: { id: string };
  zone?: { id: string; code: string; name: string; type: string; temperatureClass: string; isActive: boolean };
  readOnly?: boolean;
}) {
  const [t, f, tZone, tTemp] = await Promise.all([
    getTranslations("bins"),
    getTranslations("fields"),
    getTranslations("zoneType"),
    getTranslations("temperature"),
  ]);
  const editing = !!zone;

  return (
    <ActionForm
      action={action}
      hidden={{ warehouseId: warehouse.id, ...(zone ? { id: zone.id } : {}) }}
      cancelHref="/master-data/bins"
      submitLabel={editing ? undefined : t("createZone")}
      readOnly={readOnly}
    >
      <FormSection title={t("sections.zone")}>
        <Field name="code" label={f("code")} required defaultValue={zone?.code} readOnly={editing} maxLength={10} hint={editing ? f("codeLocked") : t("zoneCodeHint")} autoFocus={!editing} />
        <Field name="name" label={f("name")} required defaultValue={zone?.name} maxLength={80} />
        <FieldSelect name="type" label={t("zoneType")} required defaultValue={zone?.type ?? "STORAGE"} options={ZONE_TYPES.map((v) => ({ value: v, label: tZone(v) }))} hint={t("zoneTypeHint")} />
        <FieldSelect name="temperatureClass" label={t("temperature")} required defaultValue={zone?.temperatureClass ?? "AMBIENT"} options={TEMPERATURES.map((v) => ({ value: v, label: tTemp(v) }))} hint={t("temperatureHint")} />
        <FieldCheckbox name="isActive" label={f("active")} defaultChecked={zone?.isActive ?? true} />
      </FormSection>
    </ActionForm>
  );
}
