import { CheckCircle2, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type { CSSProperties } from "react";

import { BrandLogo } from "@/components/brand/brand-mark";
import { FlagLanguagePicker } from "@/components/shell/flag-language-picker";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { safeRedirectPath } from "@/lib/navigation";

import { LoginForm } from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth");
  return { title: t("signIn") };
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ callbackUrl?: string | string[]; changed?: string | string[] }> }) {
  const [t, tApp, params] = await Promise.all([getTranslations("auth"), getTranslations("app"), searchParams]);
  // Validated server-side again by the action; sanitised here so a hostile link never reaches the form.
  const callbackUrl = safeRedirectPath(params.callbackUrl);
  // Set by the password change, which signs the user out: a fixed message, never text taken from the URL.
  const passwordChanged = (Array.isArray(params.changed) ? params.changed[0] : params.changed) === "1";
  const logoName = `${tApp("name")} — ${tApp("tagline")}`;

  return (
    <main className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      {/* Brand panel: dark in both themes, like the dark logo artwork it carries. Large screens only. */}
      <aside className="auth-hero relative hidden items-center justify-center overflow-hidden lg:flex">
        <div className="auth-hero-dots absolute inset-0" aria-hidden />
        <div className="absolute top-1/2 left-1/2 size-[35rem] -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-white/15" aria-hidden />
        <div className="absolute top-1/2 left-1/2 size-[25rem] -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/12" aria-hidden />
        {/* Orbiting nodes, the logo's data-point motif: amber on the inner ring (clockwise), teal on the outer ring (counter-clockwise, slower). */}
        <div
          aria-hidden
          className="auth-orbit"
          style={{ "--orbit-size": "25rem", "--orbit-start": "-45deg", "--orbit-duration": "28s" } as CSSProperties}
        >
          <span className="auth-orbit-node size-3 bg-brand-amber shadow-[0_0_18px_4px_rgba(230,140,45,0.45)]" />
        </div>
        <div
          aria-hidden
          className="auth-orbit"
          style={{ "--orbit-size": "35rem", "--orbit-start": "130deg", "--orbit-duration": "64s", "--orbit-direction": "reverse" } as CSSProperties}
        >
          <span className="auth-orbit-node size-2 bg-[#2bb3a0] shadow-[0_0_14px_3px_rgba(43,179,160,0.4)]" />
        </div>

        <div className="relative flex flex-col items-center gap-9 px-10">
          <BrandLogo variant="dark" name={logoName} className="w-[22rem]" />
          <p className="flex items-center gap-4 text-xs font-semibold tracking-[0.32em] text-[#e9a85a] uppercase">
            <span className="h-px w-9 bg-[#e9a85a]/60" aria-hidden />
            {t("backOffice")} · {tApp("name")}
            <span className="h-px w-9 bg-[#e9a85a]/60" aria-hidden />
          </p>
        </div>
      </aside>

      <section className="relative flex flex-col bg-gradient-to-b from-background to-secondary/70 px-6 py-8 sm:px-10">
        <div className="flex justify-end">
          <ThemeToggle />
        </div>

        <div className="mx-auto flex w-full max-w-[24rem] flex-1 flex-col justify-center gap-8 pb-10">
          {/* Below lg the brand panel is hidden, so the logo moves above the form. */}
          <div className="flex justify-center lg:hidden">
            <BrandLogo name={logoName} className="w-60" />
          </div>

          <div className="space-y-6">
            <div className="space-y-3">
              <span className="block h-0.5 w-10 rounded-full bg-brand-amber" aria-hidden />
              <h1 className="font-serif text-[2.1rem] leading-tight font-medium tracking-tight text-foreground">{t("signInTitle")}</h1>
              <p className="text-sm text-muted-foreground">{t("signInSubtitle")}</p>
            </div>

            {passwordChanged && (
              <div role="status" className="flex items-start gap-2.5 rounded-lg border border-success/30 bg-success/10 px-3.5 py-3 text-sm text-success">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
                <p>{t("passwordChanged")}</p>
              </div>
            )}

            <LoginForm callbackUrl={callbackUrl} />

            <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 text-brand-amber" aria-hidden />
              {t("accessLogged")}
            </p>
          </div>

          <FlagLanguagePicker className="justify-center" />
        </div>
      </section>
    </main>
  );
}
