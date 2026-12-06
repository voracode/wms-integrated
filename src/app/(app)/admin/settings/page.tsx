import { AlertTriangle } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

import { Field, FieldCheckbox } from "@/components/forms/action-form";
import { PageHero } from "@/components/layout/page-hero";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { currentActor } from "@/lib/actions/actor";
import type { SettingDefinition } from "@/lib/admin/setting-definitions";
import { listSettings, type SettingRow } from "@/lib/admin/settings";
import { formatDateTime } from "@/lib/datetime";
import { requirePermission } from "@/lib/rbac/guards";

import { AbcFields } from "./abc-fields";
import { updateSettingAction } from "./actions";
import { SettingForm } from "./setting-form";
import { settingTextId, UNIT_KEYS } from "./setting-shared";

const GROUP_ORDER: SettingDefinition["group"][] = ["operations", "inventory", "integration", "analytics", "finance"];

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminSettings"))("title") };
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

const asObject = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** The field(s) of one setting, by kind. Everything is validated again by the server action and the setting's own rule. */
function SettingFields({ row, text }: { row: SettingRow; text: Translate }) {
  const { definition } = row;
  const unitKey = definition.unit ? UNIT_KEYS[definition.unit] : undefined;
  const unit = definition.unit ? (unitKey ? text(`units.${unitKey}`) : definition.unit) : "";
  const range = { min: definition.min ?? 0, max: definition.max ?? 0 };

  switch (definition.kind) {
    case "boolean":
      return <FieldCheckbox name="value" label={text("switchedOn")} defaultChecked={row.value === true} />;
    case "integer":
    case "number":
      return (
        <Field
          name="value"
          type="number"
          inputMode={definition.kind === "integer" ? "numeric" : "decimal"}
          min={definition.min}
          max={definition.max}
          step={definition.kind === "integer" ? 1 : 0.01}
          label={text("valueIn", { unit })}
          defaultValue={row.input}
          hint={text("rangeHint", range)}
          className="sm:max-w-xs"
        />
      );
    case "integerList":
      return <Field name="value" inputMode="text" label={text("valuesIn", { unit })} defaultValue={row.input} autoComplete="off" hint={text("listHint", range)} className="sm:max-w-md" />;
    case "abcThresholds": {
      const value = asObject(row.value);
      const fallback = asObject(definition.fallback);
      const pick = (name: "a" | "b") => (typeof value[name] === "number" ? value[name] : typeof fallback[name] === "number" ? fallback[name] : 0);
      return <AbcFields defaultA={pick("a")} defaultB={pick("b")} />;
    }
    case "glAccount": {
      const value = asObject(row.value);
      const fallback = asObject(definition.fallback);
      const read = (name: "code" | "name") => (typeof value[name] === "string" ? value[name] : typeof fallback[name] === "string" ? fallback[name] : "");
      return (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
            <Field name="code" label={text("glCode")} required defaultValue={read("code")} maxLength={12} autoComplete="off" spellCheck={false} />
            <Field name="name" label={text("glName")} required defaultValue={read("name")} maxLength={80} autoComplete="off" />
          </div>
          <p className="flex items-start gap-2 text-xs text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{text("glWarning")}</span>
          </p>
        </div>
      );
    }
  }
}

export default async function SettingsPage() {
  await requirePermission("settings.manage");
  const [t, locale, actor] = await Promise.all([getTranslations("adminSettings"), getLocale(), currentActor("settings.manage")]);
  const rows = await listSettings(actor);

  // The texts are keyed by the setting's key with dots replaced by underscores (message keys cannot contain dots).
  const text = ((key: string, values?: Record<string, string | number>) => (t as unknown as (k: string, v?: object) => string)(key, values)) as Translate;
  const has = (key: string) => (t as unknown as { has: (k: string) => boolean }).has(key);
  const itemText = (setting: string, part: "label" | "help"): string => {
    const key = `items.${settingTextId(setting)}.${part}`;
    return has(key) ? text(key) : part === "label" ? setting : "";
  };

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <PageHero title={t("title")} description={t("description")} />

      {GROUP_ORDER.map((group) => {
        const inGroup = rows.filter((row) => row.definition.group === group);
        if (inGroup.length === 0) return null;
        return (
          <section key={group} aria-labelledby={`group-${group}`} className="space-y-4">
            <h2 id={`group-${group}`} className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
              <span aria-hidden className="h-5 w-1 rounded-full bg-gradient-to-b from-brand-navy via-brand-teal to-brand-amber" />
              {t(`groups.${group}`)}
            </h2>
            <div className="dash-stagger grid gap-4 lg:grid-cols-2">
              {inGroup.map((row) => {
                const key = row.definition.key;
                const label = itemText(key, "label");
                return (
                  <Card key={key} className="dash-rise gap-4 transition-shadow hover:shadow-md">
                    <CardHeader>
                      <CardTitle className="text-base">{label}</CardTitle>
                      <CardDescription>{itemText(key, "help")}</CardDescription>
                      <p className="font-mono text-xs break-all text-muted-foreground">{key}</p>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <SettingForm action={updateSettingAction} settingKey={key}>
                        <SettingFields row={row} text={text} />
                      </SettingForm>
                      <div className="border-t pt-3 text-xs text-muted-foreground">
                        {row.stored ? (
                          row.updatedAt ? (
                            <span>
                              {row.updatedBy
                                ? t("lastChange", { user: row.updatedBy, date: formatDateTime(row.updatedAt, locale) })
                                : t("lastChangeAnon", { date: formatDateTime(row.updatedAt, locale) })}
                            </span>
                          ) : null
                        ) : (
                          <Badge variant="outline" className="font-normal text-muted-foreground">
                            {t("defaultNotStored")}
                          </Badge>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
