"use client";

import { useTranslations } from "next-intl";

import { useFormState } from "@/components/forms/action-form";
import { splitErrorCode } from "@/lib/validation";

/** Inline message for one named input of an ActionForm (the error code comes from the server action). */
export function FieldError({ name, id }: { name: string; id?: string }) {
  const { state } = useFormState();
  const tv = useTranslations("validation");
  const code = state.fieldErrors?.[name];
  if (!code) return null;
  const { key, values } = splitErrorCode(code);
  const message = tv.has(key as never) ? tv(key as never, values as never) : tv("invalidValue");
  return (
    <p id={id} role="alert" className="text-xs font-medium text-destructive">
      {message}
    </p>
  );
}

/** True when the server rejected this input, for aria-invalid. */
export function useHasFieldError(name: string): boolean {
  const { state } = useFormState();
  return !!state.fieldErrors?.[name];
}
