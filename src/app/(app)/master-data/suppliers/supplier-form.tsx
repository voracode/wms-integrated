import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox, FieldTextarea } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { UnitField } from "@/components/forms/unit-field";
import type { FormState } from "@/lib/form-state";

interface SupplierDefaults {
  id?: string;
  code?: string;
  name?: string;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  addressLine1?: string | null;
  city?: string | null;
  country?: string;
  taxId?: string | null;
  paymentTermsDays?: number;
  leadTimeDays?: number;
  notes?: string | null;
  isActive?: boolean;
}

export async function SupplierForm({
  action,
  supplier,
  unit,
  readOnly,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  supplier?: SupplierDefaults;
  /** The unit of the supplier being edited; left out when creating (the unit then comes from the switcher). */
  unit?: { code: string; name: string };
  readOnly?: boolean;
}) {
  const [t, f] = await Promise.all([getTranslations("suppliers"), getTranslations("fields")]);
  const editing = !!supplier?.id;

  return (
    <ActionForm
      action={action}
      hidden={supplier?.id ? { id: supplier.id } : undefined}
      cancelHref="/master-data/suppliers"
      submitLabel={editing ? undefined : t("create")}
      readOnly={readOnly}
    >
      <FormSection title={t("sections.identity")}>
        <UnitField locked={unit} className="sm:col-span-2" />
        <Field name="code" label={f("code")} required defaultValue={supplier?.code} readOnly={editing} maxLength={30} hint={editing ? f("codeLocked") : f("codeHint")} autoFocus={!editing} />
        <Field name="name" label={f("name")} required defaultValue={supplier?.name} maxLength={120} />
        <Field name="taxId" label={f("taxId")} defaultValue={supplier?.taxId} maxLength={40} />
        <FieldCheckbox name="isActive" label={f("active")} defaultChecked={supplier?.isActive ?? true} />
      </FormSection>

      <FormSection title={t("sections.contact")}>
        <Field name="contactName" label={f("contactName")} defaultValue={supplier?.contactName} maxLength={120} />
        <Field name="email" type="email" inputMode="email" label={f("email")} defaultValue={supplier?.email} maxLength={320} />
        <Field name="phone" type="tel" inputMode="tel" label={f("phone")} defaultValue={supplier?.phone} maxLength={40} />
        <Field name="addressLine1" label={f("address")} defaultValue={supplier?.addressLine1} maxLength={200} />
        <Field name="city" label={f("city")} defaultValue={supplier?.city} maxLength={80} />
        <Field name="country" label={f("country")} required defaultValue={supplier?.country ?? "TL"} maxLength={2} hint={f("countryHint")} className="[&_input]:uppercase" />
      </FormSection>

      <FormSection title={t("sections.terms")}>
        <Field name="paymentTermsDays" type="number" inputMode="numeric" min={0} max={365} label={t("paymentTerms")} required defaultValue={supplier?.paymentTermsDays ?? 30} hint={t("daysHint")} />
        <Field name="leadTimeDays" type="number" inputMode="numeric" min={0} max={365} label={t("leadTime")} required defaultValue={supplier?.leadTimeDays ?? 7} hint={t("daysHint")} />
        <FieldTextarea name="notes" label={f("notes")} defaultValue={supplier?.notes} rows={3} className="sm:col-span-2" />
      </FormSection>
    </ActionForm>
  );
}
