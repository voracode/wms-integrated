/**
 * Locale configuration shared by server, client and tests.
 * Kept free of Next.js imports so it can be used anywhere (including Vitest).
 */

export const locales = ["en", "tet", "pt", "id"] as const;
export type Locale = (typeof locales)[number];

/** English is the default and the fallback for anything we cannot resolve. */
export const defaultLocale: Locale = "en";

export const LOCALE_COOKIE = "NEXT_LOCALE";
/** One year — the language choice is a stable user preference. */
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export interface LocaleMeta {
  /** Name of the language in that language (never translated). */
  label: string;
  /** Compact label for the top-bar switcher: EN | TET | PT | ID. */
  short: string;
  /** Value for <html lang>. */
  htmlLang: string;
  /**
   * BCP-47 tag handed to Intl for month / weekday names and digit grouping.
   * Tetun has no ICU data, so it borrows Timor-Leste Portuguese, which matches
   * how the language is written on local forms and receipts.
   */
  intl: string;
}

export const localeMeta: Record<Locale, LocaleMeta> = {
  en: { label: "English", short: "EN", htmlLang: "en", intl: "en-US" },
  tet: { label: "Tetun", short: "TET", htmlLang: "tet", intl: "pt-TL" },
  pt: { label: "Português", short: "PT", htmlLang: "pt", intl: "pt-PT" },
  id: { label: "Bahasa Indonesia", short: "ID", htmlLang: "id", intl: "id-ID" },
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value);
}

/** Resolve the Intl tag for an app locale (falls back to English). */
export function resolveIntlLocale(locale: string | undefined): string {
  return isLocale(locale) ? localeMeta[locale].intl : localeMeta[defaultLocale].intl;
}

/**
 * Pick the best supported locale from an Accept-Language header.
 * Honours q-weights and matches on the primary subtag ("pt-BR" → "pt").
 * Returns `defaultLocale` when nothing matches.
 */
export function matchLocale(acceptLanguage: string | null | undefined): Locale {
  if (!acceptLanguage) return defaultLocale;

  const ranked = acceptLanguage
    .split(",")
    .map((part) => {
      const [tag = "", ...params] = part.trim().split(";");
      const qParam = params.find((p) => p.trim().startsWith("q="));
      const q = qParam ? Number.parseFloat(qParam.trim().slice(2)) : 1;
      return { tag: tag.trim().toLowerCase(), q: Number.isNaN(q) ? 0 : q };
    })
    .filter((entry) => entry.tag && entry.tag !== "*" && entry.q > 0)
    .sort((a, b) => b.q - a.q);

  for (const { tag } of ranked) {
    const primary = tag.split("-")[0];
    if (isLocale(primary)) return primary;
  }
  return defaultLocale;
}
