import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import type { FormState } from "@/lib/form-state";

export interface UnitDefaults {
  id?: string;
  code?: string;
  name?: string;
  legalName?: string;
  taxId?: string | null;
  logoUrl?: string | null;
  accentColor?: string | null;
  currency?: string;
  isActive?: boolean;
  isDefault?: boolean;
}

/** The form of a business unit, for "new unit" and "edit unit". The code is typed once and never changes. */
export async function UnitForm({ action, unit }: { action: (state: FormState, formData: FormData) => Promise<FormState>; unit?: UnitDefaults }) {
  const [t, f] = await Promise.all([getTranslations("adminUnits"), getTranslations("fields")]);
  const editing = !!unit?.id;

  return (
    <ActionForm action={action} hidden={unit?.id ? { id: unit.id } : undefined} cancelHref="/admin/business-units" submitLabel={editing ? undefined : t("create")}>
      <FormSection title={t("sections.identity")}>
        <Field name="code" label={f("code")} required defaultValue={unit?.code} readOnly={editing} maxLength={10} hint={editing ? f("codeLocked") : t("codeHint")} autoFocus={!editing} className="[&_input]:uppercase" />
        <Field name="name" label={f("name")} required defaultValue={unit?.name} maxLength={80} />
        <Field name="legalName" label={t("legalName")} required defaultValue={unit?.legalName} maxLength={160} hint={t("legalNameHint")} />
        <Field name="taxId" label={f("taxId")} defaultValue={unit?.taxId} maxLength={40} />
        <Field name="currency" label={t("currency")} required defaultValue={unit?.currency ?? "USD"} maxLength={3} className="[&_input]:uppercase" />
        {unit?.isDefault ? (
          // The default unit receives every row created without a unit: it cannot be switched off.
          <>
            <input type="hidden" name="isActive" value="on" />
            <p className="self-end text-sm text-muted-foreground">{t("defaultAlwaysActive")}</p>
          </>
        ) : (
          <FieldCheckbox name="isActive" label={f("active")} defaultChecked={unit?.isActive ?? true} hint={t("activeHint")} />
        )}
      </FormSection>

      <FormSection title={t("sections.identityLook")} description={t("lookDescription")}>
        <Field name="logoUrl" label={t("logo")} defaultValue={unit?.logoUrl} maxLength={300} hint={t("logoHint")} />
        <Field name="accentColor" label={t("accent")} defaultValue={unit?.accentColor} maxLength={7} hint={t("accentHint")} placeholder="#E3262B" />
      </FormSection>
    </ActionForm>
  );
}
