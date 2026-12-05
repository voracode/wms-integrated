import type { Locale } from "@/i18n/config";

import type en from "../../messages/en.json";

// Makes `useTranslations("nav")("dashboard")` and `useLocale()` fully typed:
// a missing or misspelt key is a compile error. English is the source of truth;
// the Vitest suite proves tet / pt / id contain exactly the same keys.
declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof en;
  }
}
