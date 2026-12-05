"use client";

import { AlertCircle } from "lucide-react";
import { useTranslations } from "next-intl";

import type { FormState } from "@/lib/form-state";

/** The general error of a server action result, in the user's language (unknown codes fall back to the generic text). */
export function StateError({ state, className }: { state: FormState; className?: string }) {
  const tErrors = useTranslations("errors");
  if (!state.message) return null;
  const text = tErrors.has(state.message as never)
    ? (tErrors as unknown as (key: string, values?: object) => string)(state.message, state.messageParams ?? {})
    : tErrors("generic");
  return (
    <div role="alert" className={className ?? "flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"}>
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>{text}</p>
    </div>
  );
}
