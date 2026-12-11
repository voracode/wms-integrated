import { getTranslations } from "next-intl/server";

import { Field, FieldCheckbox, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { UnitField } from "@/components/forms/unit-field";

import { scopeGroups } from "./_components/catalog-view";
import { ChecklistPicker } from "./_components/checklist-picker";
import { INTEGRATION_SYSTEMS } from "./_components/hub-shared";

export interface ApiKeyDefaults {
  name?: string;
  system?: string;
  scopes?: readonly string[];
  rateLimitPerMinute?: number;
  /** "YYYY-MM-DD" in Dili time, or empty for a key that never expires. */
  expiresOn?: string;
  /** Allowed channel codes, comma separated; empty = every channel. */
  channels?: string;
  isActive?: boolean;
}

/**
 * The fields of the API-key form, shared by "new key" and "edit key". They render inside an `ActionForm` (the
 * parent supplies the form, the action and the buttons). The system and the business unit are chosen once, at creation.
 */
export async function ApiKeyFields({ editing, defaults, unit }: { editing: boolean; defaults?: ApiKeyDefaults; unit?: { code: string; name: string } }) {
  const [t, tSystem] = await Promise.all([getTranslations("hubAdmin"), getTranslations("system")]);

  return (
    <>
      <FormSection title={t("keyForm.sections.details")}>
        <Field name="name" label={t("keyForm.name")} required defaultValue={defaults?.name} maxLength={120} autoFocus={!editing} hint={t("keyForm.nameHint")} />
        <UnitField locked={editing ? unit : undefined} />
        <FieldSelect
          name="system"
          label={t("keyForm.system")}
          required
          defaultValue={defaults?.system ?? "ERP"}
          disabled={editing}
          hint={editing ? t("keyForm.systemLocked") : t("keyForm.systemHint")}
          options={INTEGRATION_SYSTEMS.map((system) => ({ value: system, label: tSystem(system) }))}
        />
        <Field
          name="rateLimitPerMinute"
          type="number"
          inputMode="numeric"
          min={1}
          max={100000}
          label={t("keyForm.rateLimit")}
          required
          defaultValue={defaults?.rateLimitPerMinute ?? 600}
          hint={t("keyForm.rateLimitHint")}
        />
        <Field name="expiresOn" type="date" label={t("keyForm.expiresOn")} defaultValue={defaults?.expiresOn ?? ""} hint={t("keyForm.expiresOnHint")} />
        <Field name="channels" label={t("keyForm.channels")} defaultValue={defaults?.channels ?? ""} maxLength={1000} autoComplete="off" hint={t("keyForm.channelsHint")} className="sm:col-span-2" />
        {editing && <FieldCheckbox name="isActive" label={t("keyForm.active")} hint={t("keyForm.activeHint")} defaultChecked={defaults?.isActive ?? true} className="sm:col-span-2" />}
      </FormSection>

      <FormSection title={t("keyForm.sections.scopes")} description={t("keyForm.scopesDescription")} columns={1}>
        <ChecklistPicker
          fieldName="scopes"
          prefix="scope:"
          legend={t("keyForm.scopes")}
          groups={scopeGroups(t)}
          defaults={defaults?.scopes ?? []}
          required
        />
      </FormSection>
    </>
  );
}
