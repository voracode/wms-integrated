import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { UnitField } from "@/components/forms/unit-field";
import type { FormState } from "@/lib/form-state";

import { CHANNEL_TYPES } from "./channel-types";

interface ChannelDefaults {
  id?: string;
  code?: string;
  name?: string;
  type?: string;
  atpSharePercent?: { toString(): string } | number;
  slaHours?: number;
  isActive?: boolean;
}

export async function ChannelForm({
  action,
  channel,
  unit,
  readOnly,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  channel?: ChannelDefaults;
  /** The unit of the channel being edited; left out when creating (the unit then comes from the switcher). */
  unit?: { code: string; name: string };
  readOnly?: boolean;
}) {
  const [t, f] = await Promise.all([getTranslations("channels"), getTranslations("fields")]);
  const editing = !!channel?.id;

  return (
    <ActionForm
      action={action}
      hidden={channel?.id ? { id: channel.id } : undefined}
      cancelHref="/master-data/channels"
      submitLabel={editing ? undefined : t("create")}
      readOnly={readOnly}
    >
      <FormSection title={t("sections.identity")}>
        <UnitField locked={unit} className="sm:col-span-2" />
        <Field name="code" label={f("code")} required defaultValue={channel?.code} readOnly={editing} maxLength={30} hint={editing ? f("codeLocked") : f("codeHint")} autoFocus={!editing} />
        <Field name="name" label={f("name")} required defaultValue={channel?.name} maxLength={120} />
        <FieldSelect
          name="type"
          label={t("type")}
          required
          defaultValue={channel?.type ?? "MARKETPLACE"}
          options={CHANNEL_TYPES.map((type) => ({ value: type, label: t(`types.${type}`) }))}
        />
        <FieldCheckbox name="isActive" label={f("active")} hint={t("activeHint")} defaultChecked={channel?.isActive ?? true} />
      </FormSection>

      <FormSection title={t("sections.fulfilment")}>
        <Field
          name="atpSharePercent"
          type="number"
          inputMode="decimal"
          min={0}
          max={100}
          step={0.01}
          label={t("atpShare")}
          required
          defaultValue={channel?.atpSharePercent === undefined ? 100 : channel.atpSharePercent.toString()}
          hint={t("atpShareHint")}
        />
        <Field name="slaHours" type="number" inputMode="numeric" min={1} max={8760} label={t("slaHours")} required defaultValue={channel?.slaHours ?? 24} hint={t("slaHoursHint")} />
      </FormSection>
    </ActionForm>
  );
}
