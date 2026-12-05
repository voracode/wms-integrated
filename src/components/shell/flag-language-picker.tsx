"use client";

import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";

import { Flag } from "@/components/brand/flags";
import { localeMeta, type Locale } from "@/i18n/config";
import { setLocaleAction } from "@/lib/actions/preferences";
import { cn } from "@/lib/utils";

/** Tetun first: it is the working language of most users. */
const ORDER: readonly Locale[] = ["tet", "pt", "en", "id"];

/** Four round flags, one per language, for screens with room to spare (the sign-in page). */
export function FlagLanguagePicker({ className }: { className?: string }) {
  const t = useTranslations("topbar");
  const current = useLocale();
  const [pending, startTransition] = useTransition();

  return (
    <div role="group" aria-label={t("language")} className={cn("flex items-center gap-3", className)}>
      {ORDER.map((locale) => {
        const active = locale === current;
        return (
          <button
            key={locale}
            type="button"
            lang={localeMeta[locale].htmlLang}
            disabled={pending}
            aria-label={localeMeta[locale].label}
            aria-pressed={active}
            title={localeMeta[locale].label}
            onClick={() => !active && startTransition(async () => void (await setLocaleAction(locale)))}
            className={cn(
              "grid size-10 place-items-center rounded-full outline-none transition",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              active ? "bg-brand-amber/25 ring-2 ring-brand-amber" : "opacity-80 hover:opacity-100 hover:ring-2 hover:ring-border",
              pending && "cursor-wait",
            )}
          >
            <Flag locale={locale} className="size-7 overflow-hidden rounded-full shadow-sm ring-1 ring-black/10" />
          </button>
        );
      })}
    </div>
  );
}
