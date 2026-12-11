import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldCheckbox } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import type { FormState } from "@/lib/form-state";

/** The `{awb}` placeholder, handed to the message as a value: braces cannot be written literally in an ICU message. */
const AWB_TOKEN = "{awb}";

interface CourierDefaults {
  id?: string;
  code?: string;
  name?: string;
  trackingUrlTemplate?: string | null;
  tmsCarrierCode?: string | null;
  serviceLevels?: readonly string[];
  isActive?: boolean;
}

export async function CourierForm({
  action,
  courier,
  readOnly,
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  courier?: CourierDefaults;
  readOnly?: boolean;
}) {
  const [t, f] = await Promise.all([getTranslations("couriers"), getTranslations("fields")]);
  const editing = !!courier?.id;

  return (
    <ActionForm
      action={action}
      hidden={courier?.id ? { id: courier.id } : undefined}
      cancelHref="/master-data/couriers"
      submitLabel={editing ? undefined : t("create")}
      readOnly={readOnly}
    >
      <FormSection title={t("sections.identity")}>
        <Field name="code" label={f("code")} required defaultValue={courier?.code} readOnly={editing} maxLength={30} hint={editing ? f("codeLocked") : f("codeHint")} autoFocus={!editing} />
        <Field name="name" label={f("name")} required defaultValue={courier?.name} maxLength={120} />
        <FieldCheckbox name="isActive" label={f("active")} hint={t("activeHint")} defaultChecked={courier?.isActive ?? true} className="sm:col-span-2" />
      </FormSection>

      <FormSection title={t("sections.shipping")}>
        <Field
          name="serviceLevels"
          label={t("services")}
          defaultValue={courier?.serviceLevels?.join(", ") ?? ""}
          maxLength={400}
          autoComplete="off"
          spellCheck={false}
          hint={t("servicesHint")}
          className="sm:col-span-2"
        />
        <Field
          name="trackingUrlTemplate"
          inputMode="url"
          label={t("trackingUrl")}
          defaultValue={courier?.trackingUrlTemplate ?? ""}
          maxLength={500}
          autoComplete="off"
          spellCheck={false}
          hint={t("trackingUrlHint", { token: AWB_TOKEN })}
          className="sm:col-span-2"
        />
        <Field name="tmsCarrierCode" label={t("tmsCode")} defaultValue={courier?.tmsCarrierCode ?? ""} maxLength={60} autoComplete="off" spellCheck={false} hint={t("tmsCodeHint")} />
      </FormSection>
    </ActionForm>
  );
}
