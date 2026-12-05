"use client";

import { Check, Globe } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { localeMeta, locales } from "@/i18n/config";
import { setLocaleAction } from "@/lib/actions/preferences";

/** EN | TET | PT | ID. Saves the choice in a cookie and, when signed in, on the user. */
export function LanguageSwitcher({ className }: { className?: string }) {
  const t = useTranslations("topbar");
  const current = useLocale();
  const [pending, startTransition] = useTransition();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className={className ?? "px-2.5"} disabled={pending} aria-label={t("language")}>
          <Globe aria-hidden />
          {/* Icon-only on phones so the top bar fits in 360px; the code shows from sm up. */}
          <span className="hidden font-semibold tracking-wide sm:inline">{localeMeta[current as keyof typeof localeMeta]?.short ?? "EN"}</span>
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
            <span className="w-9 text-xs font-semibold tracking-wide text-muted-foreground">{localeMeta[locale].short}</span>
            <span className="flex-1">{localeMeta[locale].label}</span>
            {locale === current && <Check className="size-4 text-primary" aria-hidden />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
