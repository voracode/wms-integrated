import { getTranslations } from "next-intl/server";

import { Field, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { UnitField } from "@/components/forms/unit-field";
import { ALL_EVENTS, EXPLICIT_ONLY_EVENTS } from "@/lib/integration/catalog";
import { MAX_CUSTOM_HEADERS } from "@/lib/integration/headers";

import { eventGroups } from "../api-keys/_components/catalog-view";
import { ChecklistPicker } from "../api-keys/_components/checklist-picker";
import { INTEGRATION_SYSTEMS } from "../api-keys/_components/hub-shared";
import { HeaderRows } from "./header-rows";

export interface EndpointDefaults {
  name?: string;
  system?: string;
  url?: string;
  subscribedEvents?: readonly string[];
  timeoutMs?: number;
  maxAttempts?: number;
}

/**
 * The fields of the endpoint form, shared by "new endpoint" and "edit endpoint". They render inside an `ActionForm`.
 * `storedHeaderNames` are the NAMES of the headers already saved: their values are never read into this page.
 */
export async function EndpointFields({ editing, defaults, storedHeaderNames, unit }: { editing: boolean; defaults?: EndpointDefaults; storedHeaderNames?: readonly string[]; unit?: { code: string; name: string } }) {
  const [t, tSystem] = await Promise.all([getTranslations("hubAdmin"), getTranslations("system")]);
  const subscribed = defaults?.subscribedEvents ?? [];
  const all = subscribed.includes(ALL_EVENTS);

  return (
    <>
      <FormSection title={t("endpointForm.sections.details")}>
        <Field name="name" label={t("endpointForm.name")} required defaultValue={defaults?.name} maxLength={120} autoFocus={!editing} hint={t("endpointForm.nameHint")} />
        <UnitField locked={editing ? unit : undefined} />
        <FieldSelect
          name="system"
          label={t("endpointForm.system")}
          required
          defaultValue={defaults?.system ?? "ERP"}
          options={INTEGRATION_SYSTEMS.map((system) => ({ value: system, label: tSystem(system) }))}
        />
        <Field
          name="url"
          type="url"
          inputMode="url"
          label={t("endpointForm.url")}
          required
          defaultValue={defaults?.url}
          maxLength={2048}
          placeholder="https://erp.example.com/hooks/wms"
          hint={t("endpointForm.urlHint")}
          autoComplete="off"
          spellCheck={false}
          className="sm:col-span-2"
        />
        <Field
          name="timeoutMs"
          type="number"
          inputMode="numeric"
          min={1000}
          max={60000}
          step={500}
          label={t("endpointForm.timeout")}
          required
          defaultValue={defaults?.timeoutMs ?? 10000}
          hint={t("endpointForm.timeoutHint")}
        />
        <Field
          name="maxAttempts"
          type="number"
          inputMode="numeric"
          min={1}
          max={25}
          label={t("endpointForm.attempts")}
          required
          defaultValue={defaults?.maxAttempts ?? 8}
          hint={t("endpointForm.attemptsHint")}
        />
      </FormSection>

      <FormSection title={t("endpointForm.sections.events")} description={t("endpointForm.eventsDescription")} columns={1}>
        <ChecklistPicker
          fieldName="events"
          prefix="event:"
          legend={t("endpointForm.events")}
          groups={eventGroups(t)}
          defaults={all ? subscribed.filter((event) => EXPLICIT_ONLY_EVENTS.has(event)) : subscribed}
          all={{ name: "allEvents", label: t("endpointForm.allEvents"), hint: t("endpointForm.allEventsHint"), defaultChecked: all, except: [...EXPLICIT_ONLY_EVENTS] }}
          required
        />
      </FormSection>

      <FormSection title={t("endpointForm.sections.headers")} columns={1}>
        <HeaderRows editing={editing} storedNames={storedHeaderNames ?? []} maxRows={MAX_CUSTOM_HEADERS} />
      </FormSection>
    </>
  );
}
