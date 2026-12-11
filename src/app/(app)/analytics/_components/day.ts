import { resolveIntlLocale } from "@/i18n/config";
import { formatDateOnlyDisplay, parseDateOnly } from "@/lib/datetime";

/** "5 Dec 2026" for a Dili calendar day key ("2026-12-05"); the day never shifts with the viewer's zone. */
export const dayLabel = (day: string, locale: string): string => formatDateOnlyDisplay(parseDateOnly(day), locale, "medium");

/** The short form for an axis tick ("5 Dec"). */
export const dayTick = (day: string, locale: string): string =>
  new Intl.DateTimeFormat(resolveIntlLocale(locale), { timeZone: "UTC", day: "numeric", month: "short" }).format(parseDateOnly(day));
