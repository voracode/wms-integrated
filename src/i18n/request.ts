import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";

import { auth } from "@/auth";
import { APP_TIMEZONE } from "@/lib/datetime";

import { isLocale, LOCALE_COOKIE, matchLocale, type Locale } from "./config";

/**
 * Resolution order:
 *   1. the language cookie set by the switcher (this device's explicit choice)
 *   2. the signed-in user's saved language (a new device after sign-in)
 *   3. the browser's Accept-Language
 *   4. English
 */
async function resolveLocale(): Promise<Locale> {
  const cookieValue = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (isLocale(cookieValue)) return cookieValue;

  const session = await auth();
  if (isLocale(session?.user?.locale)) return session.user.locale;

  return matchLocale((await headers()).get("accept-language"));
}

export default getRequestConfig(async () => {
  const locale = await resolveLocale();

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
    // Every timestamp in the UI is rendered in Timor-Leste time, whatever the
    // server or the browser is set to. Storage stays UTC.
    timeZone: APP_TIMEZONE,
    formats: {
      dateTime: {
        date: { year: "numeric", month: "short", day: "2-digit" },
        time: { hour: "2-digit", minute: "2-digit", hour12: false },
        dateTime: {
          year: "numeric",
          month: "short",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        },
      },
    },
  };
});
