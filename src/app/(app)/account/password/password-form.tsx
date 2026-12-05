"use client";

import { Check, Eye, EyeOff, Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { ActionForm, useFormState } from "@/components/forms/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordProblem } from "@/lib/auth/policy";
import type { FormState } from "@/lib/form-state";

interface FieldProps {
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  /** Where the field's own problem is described, if it has one (the rules list, or a live check). */
  describedBy?: string;
  autoFocus?: boolean;
}

/** A password field with its own show / hide switch and its server-side error (no value is ever echoed back by the server). */
function PasswordField({ name, label, value, onChange, autoComplete, describedBy, autoFocus }: FieldProps) {
  const t = useTranslations("auth");
  const tCommon = useTranslations("common");
  const tv = useTranslations("validation");
  const tAccount = useTranslations("account");
  const { state } = useFormState();
  const [reveal, setReveal] = useState(false);
  const id = useId();

  const code = state.fieldErrors?.[name];
  const error = !code ? null : code === "mismatch" ? tAccount("mismatch") : tv.has(code.split(":")[0] as never) ? tv(code.split(":")[0] as never, { max: name === "currentPassword" ? 200 : 1000 } as never) : tv("invalidValue");

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="gap-1">
        {label}
        <span className="text-destructive" aria-hidden>*</span>
        <span className="sr-only">({tCommon("required")})</span>
      </Label>
      <div className="relative">
        <Input
          id={id}
          name={name}
          type={reveal ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          spellCheck={false}
          autoCapitalize="none"
          aria-invalid={!!error}
          aria-describedby={[error ? `${id}-error` : null, describedBy].filter(Boolean).join(" ") || undefined}
          className="pr-11"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="absolute inset-y-0 right-0 text-muted-foreground"
          onClick={() => setReveal((current) => !current)}
          aria-label={reveal ? t("hidePassword") : t("showPassword")}
          aria-pressed={reveal}
        >
          {reveal ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** The three fields, the rules, and a live reading of the new password. The server applies the same rules and decides. */
function PasswordFields({ email }: { email: string }) {
  const t = useTranslations("account");
  const base = useId();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");

  const problem = next === "" ? null : passwordProblem(next, { email, current });
  const limits = { min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH };
  const mismatch = confirm !== "" && confirm !== next;

  return (
    <div className="space-y-5">
      {/* Lets a password manager pair the new password with the right account; it carries no secret and is never read aloud. */}
      <input type="text" name="username" value={email} readOnly autoComplete="username" tabIndex={-1} aria-hidden className="sr-only" />
      <PasswordField name="currentPassword" label={t("current")} value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />
      <PasswordField name="newPassword" label={t("new")} value={next} onChange={setNext} autoComplete="new-password" describedBy={`${base}-rules ${base}-feedback`} />

      <div id={`${base}-rules`} className="rounded-lg border bg-muted/40 p-4 text-sm">
        <p className="font-medium">{t("rulesTitle")}</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
          <li>{t("rules.length", limits)}</li>
          <li>{t("rules.kinds")}</li>
          <li>{t("rules.common")}</li>
          <li>{t("rules.identity")}</li>
          <li>{t("rules.different")}</li>
        </ul>
      </div>

      <p id={`${base}-feedback`} role="status" aria-live="polite" className={problem ? "flex items-start gap-2 text-sm font-medium text-destructive" : next === "" ? "flex items-start gap-2 text-sm text-muted-foreground" : "flex items-start gap-2 text-sm font-medium text-success"}>
        {next === "" ? <Info className="mt-0.5 size-4 shrink-0" aria-hidden /> : problem ? null : <Check className="mt-0.5 size-4 shrink-0" aria-hidden />}
        <span>{next === "" ? t("feedback.empty") : problem ? t(`problems.${problem}`, limits) : t("feedback.ok")}</span>
      </p>

      <div className="space-y-1.5">
        <PasswordField name="confirmPassword" label={t("confirm")} value={confirm} onChange={setConfirm} autoComplete="new-password" describedBy={mismatch ? `${base}-mismatch` : undefined} />
        <p id={`${base}-mismatch`} role="status" aria-live="polite" className="min-h-4 text-xs font-medium text-destructive">
          {mismatch ? t("mismatch") : ""}
        </p>
      </div>
    </div>
  );
}

export function PasswordForm({ action, email }: { action: (state: FormState, formData: FormData) => Promise<FormState>; email: string }) {
  const t = useTranslations("account");
  return (
    <ActionForm action={action} submitLabel={t("submit")}>
      <PasswordFields email={email} />
    </ActionForm>
  );
}
