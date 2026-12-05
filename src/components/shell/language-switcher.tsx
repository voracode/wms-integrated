"use client";

import { Check } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";

import { Flag } from "@/components/brand/flags";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { defaultLocale, isLocale, localeMeta, locales, type Locale } from "@/i18n/config";
import { setLocaleAction } from "@/lib/actions/preferences";

/** One flag per language (EN, TET, PT, ID). Saves the choice in a cookie and, when signed in, on the user. */
export function LanguageSwitcher({ className }: { className?: string }) {
  const t = useTranslations("topbar");
  const current = useLocale();
  // The cookie could in theory hold a locale we no longer ship; fall back to the default language.
  const currentLocale: Locale = isLocale(current) ? current : defaultLocale;
  const [pending, startTransition] = useTransition();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={className ?? "px-2.5"}
          disabled={pending}
          aria-label={`${t("language")}: ${localeMeta[currentLocale].label}`}
          title={localeMeta[currentLocale].label}
        >
          {/* The flag of the active language; it is small enough to keep in the 360px phone top bar. */}
          <Flag locale={currentLocale} className="size-5 overflow-hidden rounded-full shadow-sm ring-1 ring-black/10" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuLabel>{t("language")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {locales.map((locale) => (
          <DropdownMenuItem
            key={locale}
            lang={localeMeta[locale].htmlLang}
            onSelect={() => startTransition(async () => void (await setLocaleAction(locale)))}
          >
            <Flag locale={locale} className="size-5 shrink-0 overflow-hidden rounded-full shadow-sm ring-1 ring-black/10" />
            <span className="flex-1">{localeMeta[locale].label}</span>
            {locale === current && <Check className="size-4 text-primary" aria-hidden />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
