"use client";

import { AlertCircle, Eye, EyeOff, Loader2, Lock, LogIn, Mail } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { loginAction, type LoginState } from "./actions";

const LABEL = "text-xs font-medium tracking-wider text-muted-foreground uppercase";
const FIELD = "h-12 rounded-lg bg-card pl-10 text-base shadow-xs md:text-sm";

export function LoginForm({ callbackUrl }: { callbackUrl: string }) {
  const t = useTranslations("auth");
  const tv = useTranslations("validation");
  const te = useTranslations("errors");
  const [state, formAction, pending] = useActionState<LoginState, FormData>(loginAction, {});
  const [reveal, setReveal] = useState(false);

  const message =
    state.error === "validation"
      ? tv("required")
      : state.error === "unavailable"
        ? te("generic")
        : state.error
          ? t(state.error)
          : null;

  return (
    <form action={formAction} className="space-y-5" noValidate>
      <input type="hidden" name="callbackUrl" value={callbackUrl} />

      {message && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-sm text-destructive"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>{message}</p>
        </div>
      )}

      <div className="space-y-2">
        <label htmlFor="email" className={LABEL}>
          {t("email")}
        </label>
        <div className="relative">
          <Mail className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            id="email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="username"
            autoFocus
            required
            defaultValue={state.email}
            placeholder={t("emailPlaceholder")}
            aria-invalid={!!state.error}
            className={FIELD}
          />
        </div>
      </div>

      <div className="space-y-2">
        <label htmlFor="password" className={LABEL}>
          {t("password")}
        </label>
        <div className="relative">
          <Lock className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            id="password"
            name="password"
            type={reveal ? "text" : "password"}
            autoComplete="current-password"
            required
            aria-invalid={!!state.error}
            className={`${FIELD} pr-12`}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute inset-y-0 right-0 h-12 w-12 rounded-l-none text-muted-foreground"
            onClick={() => setReveal((v) => !v)}
            aria-label={reveal ? t("hidePassword") : t("showPassword")}
            aria-pressed={reveal}
          >
            {reveal ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
          </Button>
        </div>
      </div>

      <Button type="submit" size="lg" className="h-12 w-full rounded-full text-base shadow-sm md:text-sm" disabled={pending}>
        {pending ? <Loader2 className="animate-spin" aria-hidden /> : <LogIn aria-hidden />}
        {pending ? t("signingIn") : t("signIn")}
      </Button>
    </form>
  );
}
