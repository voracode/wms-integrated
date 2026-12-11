import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { UnitField } from "@/components/forms/unit-field";
import type { FormState } from "@/lib/form-state";
import { APP_TIMEZONE } from "@/lib/datetime";

interface WarehouseDefaults {
  id?: string;
  code?: string;
  name?: string;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  municipality?: string | null;
  postalCode?: string | null;
  country?: string;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  externalId?: string | null;
  isActive?: boolean;
}

export async function WarehouseForm({
  action,
  warehouse,
  unit,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  warehouse?: WarehouseDefaults;
  /** The unit of the warehouse being edited; left out when creating (the unit then comes from the switcher). */
  unit?: { code: string; name: string };
}) {
  const [t, f] = await Promise.all([getTranslations("warehouses"), getTranslations("fields")]);
  const editing = !!warehouse?.id;

  return (
    <ActionForm
      action={action}
      hidden={warehouse?.id ? { id: warehouse.id } : undefined}
      cancelHref="/master-data/warehouses"
      submitLabel={editing ? undefined : t("create")}
    >
      <FormSection title={t("sections.identity")}>
        <UnitField locked={unit} className="sm:col-span-2" />
        <Field name="code" label={f("code")} required defaultValue={warehouse?.code} readOnly={editing} maxLength={10} hint={editing ? f("codeLocked") : t("codeHint")} autoFocus={!editing} />
        <Field name="name" label={f("name")} required defaultValue={warehouse?.name} maxLength={120} />
        <Field name="externalId" label={t("externalId")} defaultValue={warehouse?.externalId} maxLength={60} hint={t("externalIdHint")} />
        <Field name="timezone" label={t("timezone")} defaultValue={APP_TIMEZONE} readOnly disabled hint={t("timezoneHint")} />
        <FieldCheckbox name="isActive" label={f("active")} defaultChecked={warehouse?.isActive ?? true} />
        {!editing && <FieldCheckbox name="provisionLayout" label={t("provisionLayout")} hint={t("provisionLayoutHint")} defaultChecked />}
      </FormSection>

      <FormSection title={t("sections.address")}>
        <Field name="addressLine1" label={f("address")} defaultValue={warehouse?.addressLine1} maxLength={200} />
        <Field name="addressLine2" label={f("address2")} defaultValue={warehouse?.addressLine2} maxLength={200} />
        <Field name="city" label={f("city")} defaultValue={warehouse?.city} maxLength={80} />
        <Field name="municipality" label={f("municipality")} defaultValue={warehouse?.municipality} maxLength={80} />
        <Field name="postalCode" label={f("postalCode")} defaultValue={warehouse?.postalCode} maxLength={20} />
        <Field name="country" label={f("country")} required defaultValue={warehouse?.country ?? "TL"} maxLength={2} hint={f("countryHint")} className="[&_input]:uppercase" />
      </FormSection>

      <FormSection title={t("sections.contact")}>
        <Field name="contactName" label={f("contactName")} defaultValue={warehouse?.contactName} maxLength={120} />
        <Field name="contactPhone" type="tel" inputMode="tel" label={f("phone")} defaultValue={warehouse?.contactPhone} maxLength={40} />
        <Field name="contactEmail" type="email" inputMode="email" label={f("email")} defaultValue={warehouse?.contactEmail} maxLength={320} />
      </FormSection>
    </ActionForm>
  );
}
