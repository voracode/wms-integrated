import { z } from "zod";

import { parseDateOnly } from "./datetime";

/**
 * Zod building blocks for server-validated forms.
 *
 * Messages are NOT prose: they are translation keys under `validation.*`
 * (optionally "key:param", e.g. "maxLength:80"). The form layer translates them
 * into the user's language, so one schema serves all four locales.
 *
 * FormData only ever contains strings, so every helper starts from a string.
 */

export const text = (max = 200) =>
  z.string().trim().min(1, "required").max(max, `maxLength:${max}`);

/** Optional free text; empty becomes null. */
export const optionalText = (max = 200) =>
  z
    .string()
    .trim()
    .max(max, `maxLength:${max}`)
    .transform((value) => (value === "" ? null : value));

/** Business code: letters, digits and . _ - / ; stored upper-case. */
export const code = (max = 40) =>
  z
    .string()
    .trim()
    .min(1, "required")
    .max(max, `maxLength:${max}`)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._\-/]*$/, "invalidCode")
    .transform((value) => value.toUpperCase());

export const optionalEmail = z
  .string()
  .trim()
  .max(320, "maxLength:320")
  .refine((value) => value === "" || z.email().safeParse(value).success, "invalidEmail")
  .transform((value) => (value === "" ? null : value.toLowerCase()));

export const uuid = z.string().trim().min(1, "required").pipe(z.uuid("invalidValue"));

/** True for a well-formed UUID. Check ids that arrive from forms BEFORE querying: Postgres rejects malformed ones with an error. */
export const isUuid = (value: unknown): value is string => typeof value === "string" && z.uuid().safeParse(value).success;

export const optionalUuid = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value))
  .pipe(z.uuid("invalidValue").nullable());

export const oneOf = <const T extends readonly [string, ...string[]]>(values: T) =>
  z.enum(values, { error: "invalidValue" });

/** HTML checkbox: present ("on") = true, absent = false. */
export const checkbox = z
  .string()
  .optional()
  .transform((value) => value === "on" || value === "true" || value === "1");

interface NumberOptions {
  min?: number;
  max?: number;
  int?: boolean;
  /** Strictly greater than min instead of >= min. */
  exclusiveMin?: boolean;
}

/**
 * Plain decimal notation only. `Number()` alone also accepts "0x10", "1e3", "Infinity" and "1e-10", none of which
 * a person means when typing a quantity or a weight into a form.
 */
const PLAIN_DECIMAL = /^-?\d{1,15}(\.\d{1,6})?$/;

function checkNumber(value: string, options: NumberOptions, ctx: z.RefinementCtx): number {
  const normalised = value.replace(",", ".");
  const n = Number(normalised);
  if (!PLAIN_DECIMAL.test(normalised) || !Number.isFinite(n)) {
    ctx.addIssue({ code: "custom", message: "invalidNumber" });
    return z.NEVER;
  }
  if (options.int && !Number.isInteger(n)) {
    ctx.addIssue({ code: "custom", message: "integer" });
    return z.NEVER;
  }
  const min = options.min;
  if (min !== undefined && (options.exclusiveMin ? n <= min : n < min)) {
    ctx.addIssue({ code: "custom", message: min === 0 ? (options.exclusiveMin ? "positiveNumber" : "nonNegativeNumber") : `tooSmall:${min}` });
    return z.NEVER;
  }
  if (options.max !== undefined && n > options.max) {
    ctx.addIssue({ code: "custom", message: `tooLarge:${options.max}` });
    return z.NEVER;
  }
  return n;
}

/** Required number. */
export const num = (options: NumberOptions = {}) =>
  z.string().trim().min(1, "required").transform((value, ctx) => checkNumber(value, options, ctx));

/** Optional number; empty becomes null. */
export const optionalNum = (options: NumberOptions = {}) =>
  z
    .string()
    .trim()
    .transform((value, ctx) => (value === "" ? null : checkNumber(value, options, ctx)));

/** Money / cost with up to `scale` decimals, kept as an exact decimal string. */
export const decimal = (scale = 4, options: { max?: number } = {}) =>
  z
    .string()
    .trim()
    .min(1, "required")
    .transform((value, ctx) => {
      const normalised = value.replace(",", ".");
      const pattern = new RegExp(`^\\d+(\\.\\d{1,${scale}})?$`);
      if (!pattern.test(normalised)) {
        ctx.addIssue({ code: "custom", message: "invalidNumber" });
        return z.NEVER;
      }
      if (options.max !== undefined && Number(normalised) > options.max) {
        ctx.addIssue({ code: "custom", message: `tooLarge:${options.max}` });
        return z.NEVER;
      }
      return normalised;
    });

/** "YYYY-MM-DD" → date-only value (00:00Z), the shape of @db.Date columns. */
export const dateOnly = z
  .string()
  .trim()
  .min(1, "required")
  .transform((value, ctx) => {
    try {
      return parseDateOnly(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "invalidDate" });
      return z.NEVER;
    }
  });

export const optionalDateOnly = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (value === "") return null;
    try {
      return parseDateOnly(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "invalidDate" });
      return z.NEVER;
    }
  });

// ── turning zod errors into field → code maps ────────────────────────────────

const CODE_PATTERN = /^[a-zA-Z]+(:-?\d+(\.\d+)?)?$/;

/**
 * First error per field, as a translation code. Anything that is not one of our
 * own codes (zod's built-in English text, e.g. for a missing field) becomes
 * "required" for missing values and "invalidValue" otherwise.
 */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.join(".");
    if (path in result) continue;
    result[path] = CODE_PATTERN.test(issue.message)
      ? issue.message
      : issue.code === "invalid_type" && issue.message.includes("received undefined")
        ? "required"
        : "invalidValue";
  }
  return result;
}

/** Split "maxLength:80" into the message key and its ICU argument. */
export function splitErrorCode(codeString: string): { key: string; values: Record<string, number> } {
  const [key = "invalidValue", argument] = codeString.split(":");
  const n = argument === undefined ? undefined : Number(argument);
  if (n === undefined) return { key, values: {} };
  const name = key === "maxLength" || key === "tooLarge" || key === "quantityExceeds" ? "max" : "min";
  return { key, values: { [name]: n } };
}
