"use client";

import { AlertCircle, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { createContext, useActionState, useContext, useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { initialFormState, type FormState } from "@/lib/form-state";
import { splitErrorCode } from "@/lib/validation";
import { cn } from "@/lib/utils";

interface FormCtx {
  state: FormState;
  pending: boolean;
}
const Ctx = createContext<FormCtx>({ state: initialFormState, pending: false });

interface ActionFormProps {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  children: ReactNode;
  submitLabel?: string;
  cancelHref?: string;
  /** Hidden fields (e.g. the record id) that must travel with the submit. */
  hidden?: Record<string, string>;
  className?: string;
  /** Hide the default button row when the form supplies its own. */
  bare?: boolean;
  /** View-only: every field is disabled and there is no submit button (roles without write access). */
  readOnly?: boolean;
}

/**
 * Form bound to a server action. The action returns a FormState only on
 * failure (success redirects); this component shows the general error, hands
 * per-field errors and the user's previous input to the <Field>s, and disables
 * the submit button while the request runs.
 */
export function ActionForm({ action, children, submitLabel, cancelHref, hidden, className, bare, readOnly }: ActionFormProps) {
  const t = useTranslations("form");
  const tCommon = useTranslations("common");
  const tErrors = useTranslations("errors");
  const [state, formAction, pending] = useActionState(action, initialFormState);

  const generalError = state.message
    ? tErrors.has(state.message as never)
      ? (tErrors as unknown as (key: string, values?: object) => string)(state.message, state.messageParams ?? {})
      : tErrors("generic")
    : null;
  const hasFieldErrors = !!state.fieldErrors && Object.keys(state.fieldErrors).length > 0;

  return (
    <Ctx.Provider value={{ state, pending }}>
      <form action={formAction} className={cn("space-y-6", className)} noValidate>
        {Object.entries(hidden ?? {}).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}

        {(generalError || hasFieldErrors) && (
          <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>{generalError ?? t("fixErrors")}</p>
          </div>
        )}

        {/* A disabled fieldset disables every control inside it, natively. */}
        <fieldset disabled={readOnly} className="min-w-0 space-y-6 border-0 p-0">
          {children}
        </fieldset>

        {!bare && !readOnly && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-5">
            <Button type="submit" disabled={pending} className="min-w-28">
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              {pending ? t("saving") : (submitLabel ?? tCommon("save"))}
            </Button>
            {cancelHref && (
              <Button asChild variant="ghost">
                <Link href={cancelHref}>{tCommon("cancel")}</Link>
              </Button>
            )}
          </div>
        )}
      </form>
    </Ctx.Provider>
  );
}

export const useFormState = () => useContext(Ctx);

// ── fields ───────────────────────────────────────────────────────────────────

interface FieldBase {
  name: string;
  label: string;
  hint?: string;
  required?: boolean;
  className?: string;
}

function useField(name: string, fallback: string | undefined) {
  const { state } = useFormState();
  const tv = useTranslations("validation");
  const id = useId();
  const code = state.fieldErrors?.[name];
  let error: string | null = null;
  if (code) {
    const { key, values } = splitErrorCode(code);
    error = tv.has(key as never) ? tv(key as never, values as never) : tv("invalidValue");
  }
  return { id, error, value: state.values?.[name] ?? fallback ?? "" };
}

function FieldFrame({ id, label, hint, required, error, className, children }: FieldBase & { id: string; error: string | null; children: ReactNode }) {
  const tCommon = useTranslations("common");
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id} className="gap-1">
        {label}
        {required && <span className="text-destructive" aria-hidden>*</span>}
        {required && <span className="sr-only">({tCommon("required")})</span>}
      </Label>
      {children}
      {hint && !error && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

type InputExtras = Omit<React.ComponentProps<typeof Input>, "name" | "defaultValue" | "id" | "required">;

export function Field({ name, label, hint, required, className, defaultValue, ...input }: FieldBase & InputExtras & { defaultValue?: string | number | null }) {
  const { id, error, value } = useField(name, defaultValue == null ? undefined : String(defaultValue));
  return (
    <FieldFrame id={id} name={name} label={label} hint={hint} required={required} error={error} className={className}>
      <Input
        id={id}
        name={name}
        defaultValue={value}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        {...input}
      />
    </FieldFrame>
  );
}

export function FieldSelect({
  name, label, hint, required, className, options, defaultValue, emptyLabel, disabled,
}: FieldBase & { options: { value: string; label: string }[]; defaultValue?: string | null; emptyLabel?: string; disabled?: boolean }) {
  const { id, error, value } = useField(name, defaultValue ?? undefined);
  return (
    <FieldFrame id={id} name={name} label={label} hint={hint} required={required} error={error} className={className}>
      <NativeSelect id={id} name={name} defaultValue={value} aria-invalid={!!error} disabled={disabled}>
        {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </FieldFrame>
  );
}

export function FieldTextarea({ name, label, hint, required, className, defaultValue, rows = 3 }: FieldBase & { defaultValue?: string | null; rows?: number }) {
  const { id, error, value } = useField(name, defaultValue ?? undefined);
  return (
    <FieldFrame id={id} name={name} label={label} hint={hint} required={required} error={error} className={className}>
      <Textarea id={id} name={name} defaultValue={value} rows={rows} aria-invalid={!!error} />
    </FieldFrame>
  );
}

export function FieldCheckbox({ name, label, hint, className, defaultChecked }: Omit<FieldBase, "required"> & { defaultChecked?: boolean }) {
  const { state } = useFormState();
  const id = useId();
  // After a failed submit an unticked box is simply absent from the echoed values.
  const checked = state.values ? state.values[name] === "on" : (defaultChecked ?? false);
  return (
    <div className={cn("flex items-start gap-3 py-1", className)}>
      <input
        id={id}
        type="checkbox"
        name={name}
        defaultChecked={checked}
        key={String(checked)}
        className="mt-0.5 size-[18px] cursor-pointer rounded border-input accent-[var(--primary)]"
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      <div className="space-y-0.5">
        <Label htmlFor={id} className="cursor-pointer">
          {label}
        </Label>
        {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}
