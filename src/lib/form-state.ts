import type { z } from "zod";

import { fieldErrors } from "./validation";

/**
 * Result of a form server action that did NOT redirect. (Successful saves
 * redirect, so a state only ever describes a problem.)
 */
export interface FormState {
  status: "idle" | "error";
  /** Key under `errors.*` for a problem not tied to one field. */
  message?: string;
  /** Values for the message's ICU placeholders, e.g. { max: 8 }. */
  messageParams?: Record<string, string | number>;
  /** field name → code under `validation.*` (optionally "code:param"). */
  fieldErrors?: Record<string, string>;
  /** What the user typed, so a failed submit never wipes the form. */
  values?: Record<string, string>;
}

export const initialFormState: FormState = { status: "idle" };

/** All string entries of a FormData (files and repeated keys are not used by these forms). */
export function formValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string" && !key.startsWith("$ACTION")) values[key] = value;
  }
  return values;
}

export const formError = (
  values: Record<string, string>,
  message: string,
  errors?: Record<string, string>,
  messageParams?: Record<string, string | number>,
): FormState => ({
  status: "error",
  message,
  messageParams,
  fieldErrors: errors,
  values,
});

/** Validate form input; on failure return a ready-to-return FormState. */
export function parseForm<S extends z.ZodType>(
  schema: S,
  values: Record<string, string>,
): { ok: true; data: z.output<S> } | { ok: false; state: FormState } {
  const parsed = schema.safeParse(values);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, state: { status: "error", fieldErrors: fieldErrors(parsed.error), values } };
}

/** Prisma unique-constraint violation (P2002) → the field(s) that collided. */
export function uniqueViolation(error: unknown): string[] | null {
  const e = error as { code?: string; meta?: { target?: string[] | string; driverAdapterError?: { cause?: { constraint?: { fields?: string[] } } } } } | null;
  if (e?.code !== "P2002") return null;
  const target = e.meta?.target;
  const fields = Array.isArray(target)
    ? target
    : typeof target === "string"
      ? [target]
      : (e.meta?.driverAdapterError?.cause?.constraint?.fields ?? []);
  return fields;
}
