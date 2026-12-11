"use client";

import { CheckCircle2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useState, type ReactNode } from "react";

import { ActionForm } from "@/components/forms/action-form";
import type { FormState } from "@/lib/form-state";

import type { SettingFormState } from "./setting-shared";

interface Props {
  action: (state: SettingFormState, formData: FormData) => Promise<SettingFormState>;
  /** The setting's key, sent with the form. */
  settingKey: string;
  children: ReactNode;
}

/**
 * One setting's form. Saving does not redirect (the page holds many settings and the reader should stay where they
 * are), so the result is looked at here: a success is announced next to the button until the next edit.
 */
export function SettingForm({ action, settingKey, children }: Props) {
  const t = useTranslations("adminSettings");
  const [saved, setSaved] = useState(false);

  const wrapped = useCallback(
    async (previous: FormState, formData: FormData): Promise<FormState> => {
      setSaved(false);
      const result = await action(previous, formData);
      if (result.saved) setSaved(true);
      return result.saved ? { status: "idle" } : result;
    },
    [action],
  );

  return (
    <ActionForm action={wrapped} hidden={{ key: settingKey }} className="space-y-4">
      {/* A change event bubbles up from any field in the group, so the "Saved" note never outlives the edit it confirmed. */}
      <div onChange={() => setSaved(false)} className="space-y-4">
        {children}
      </div>
      <p role="status" aria-live="polite" className="min-h-5 text-sm">
        {saved && (
          <span className="inline-flex items-center gap-1.5 font-medium text-success">
            <CheckCircle2 className="size-4" aria-hidden />
            {t("saved")}
          </span>
        )}
      </p>
    </ActionForm>
  );
}
