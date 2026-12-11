"use client";

import { useCallback, useState, type ReactNode } from "react";

import { ActionForm } from "@/components/forms/action-form";
import type { FormState } from "@/lib/form-state";

import type { HubFormState } from "./hub-shared";
import { SecretBox } from "./secret-box";

interface Props {
  /** A server action that returns the secret in its result instead of redirecting. */
  action: (state: HubFormState, formData: FormData) => Promise<HubFormState>;
  children: ReactNode;
  submitLabel: string;
  cancelHref: string;
  secretTitle: string;
  secretDescription: string;
  /** Shown under the secret once it has been issued (links back to the list or to the new record). */
  afterSecret: ReactNode;
}

/**
 * A create form whose server action answers with a secret. The ordinary form hands its result to `ActionForm`; this
 * wrapper looks at the result first, keeps the secret in memory only, and swaps the form for the secret box so the
 * same form cannot be submitted twice by accident. Nothing is written to the URL, storage or the console.
 */
export function SecretActionForm({ action, children, submitLabel, cancelHref, secretTitle, secretDescription, afterSecret }: Props) {
  const [secret, setSecret] = useState<string | null>(null);

  const wrapped = useCallback(
    async (previous: FormState, formData: FormData): Promise<FormState> => {
      const result = await action(previous, formData);
      if (result.secret) {
        setSecret(result.secret);
        return { status: "idle" };
      }
      return result;
    },
    [action],
  );

  if (secret) {
    return (
      <SecretBox title={secretTitle} secret={secret} description={secretDescription}>
        {afterSecret}
      </SecretBox>
    );
  }

  return (
    <ActionForm action={wrapped} submitLabel={submitLabel} cancelHref={cancelHref}>
      {children}
    </ActionForm>
  );
}
