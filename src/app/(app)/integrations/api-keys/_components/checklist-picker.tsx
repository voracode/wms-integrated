"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useFormState } from "@/components/forms/action-form";
import { splitErrorCode } from "@/lib/validation";

export interface PickerGroup {
  title: string;
  items: { value: string; label: string; hint: string }[];
}

interface Props {
  /** Key of the field error this picker shows (`state.fieldErrors[fieldName]`). */
  fieldName: string;
  /** Every box is submitted as `<prefix><value>` = "on". */
  prefix: string;
  legend: string;
  description?: string;
  groups: PickerGroup[];
  /** Values ticked when the form first opens. */
  defaults: readonly string[];
  /**
   * An "everything" choice (all events): when ticked the individual boxes are switched off, except the `except` ones,
   * which "everything" does not include and which stay choosable beside it.
   */
  all?: { name: string; label: string; hint: string; defaultChecked: boolean; except?: readonly string[] };
  required?: boolean;
}

/**
 * A grouped checklist (scopes, events), each choice with its description. The boxes are controlled, so what the user
 * ticked survives a failed submit and the form reset that follows an action.
 */
export function ChecklistPicker({ fieldName, prefix, legend, description, groups, defaults, all, required }: Props) {
  const { state } = useFormState();
  const tv = useTranslations("validation");
  const tCommon = useTranslations("common");
  const base = useId();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(defaults));
  const [everything, setEverything] = useState(all?.defaultChecked ?? false);

  const code = state.fieldErrors?.[fieldName];
  let error: string | null = null;
  if (code) {
    const { key, values } = splitErrorCode(code);
    error = tv.has(key as never) ? tv(key as never, values as never) : tv("invalidValue");
  }

  const toggle = (value: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(value);
      else next.delete(value);
      return next;
    });

  const describedBy = [description ? `${base}-description` : null, error ? `${base}-error` : null].filter(Boolean).join(" ") || undefined;

  return (
    <fieldset className="min-w-0 space-y-4 border-0 p-0 sm:col-span-2" aria-describedby={describedBy}>
      <legend className="gap-1 text-sm font-medium">
        {legend}
        {required && <span className="text-destructive" aria-hidden> *</span>}
        {required && <span className="sr-only"> ({tCommon("required")})</span>}
      </legend>
      {description && (
        <p id={`${base}-description`} className="text-xs text-muted-foreground">
          {description}
        </p>
      )}

      {all && (
        <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
          <input
            id={`${base}-all`}
            type="checkbox"
            name={all.name}
            checked={everything}
            onChange={(event) => setEverything(event.target.checked)}
            className="mt-0.5 size-[18px] cursor-pointer rounded border-input accent-[var(--primary)]"
            aria-describedby={`${base}-all-hint`}
          />
          <div className="space-y-0.5">
            <label htmlFor={`${base}-all`} className="cursor-pointer text-sm font-medium">
              {all.label}
            </label>
            <p id={`${base}-all-hint`} className="text-xs text-muted-foreground">
              {all.hint}
            </p>
          </div>
        </div>
      )}

      {groups.map((group, groupIndex) => (
        <div key={group.title} className="space-y-2">
          <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{group.title}</p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {group.items.map((item) => {
              const id = `${base}-${groupIndex}-${item.value}`;
              return (
                <li key={item.value} className="flex items-start gap-3 rounded-lg border p-3">
                  <input
                    id={id}
                    type="checkbox"
                    name={`${prefix}${item.value}`}
                    checked={picked.has(item.value)}
                    disabled={everything && !all?.except?.includes(item.value)}
                    onChange={(event) => toggle(item.value, event.target.checked)}
                    className="mt-0.5 size-[18px] cursor-pointer rounded border-input accent-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50"
                    aria-describedby={`${id}-hint`}
                  />
                  <div className="min-w-0 space-y-0.5">
                    <label htmlFor={id} className="cursor-pointer font-mono text-sm font-medium break-all">
                      {item.label}
                    </label>
                    <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                      {item.hint}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      {error && (
        <p id={`${base}-error`} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
