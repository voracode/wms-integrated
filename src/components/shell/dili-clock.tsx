"use client";

import { Clock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";

import { APP_UTC_OFFSET_LABEL, formatTime } from "@/lib/datetime";

const TICK_MS = 15_000;

function subscribe(onTick: () => void): () => void {
  const timer = setInterval(onTick, TICK_MS);
  return () => clearInterval(timer);
}

// A number that changes every tick, so React re-renders on the interval only.
const getTick = () => Math.floor(Date.now() / TICK_MS);
// null on the server and during hydration: server and browser would otherwise disagree by seconds.
const getServerTick = () => null;

/** Wall clock in Asia/Dili — what every timestamp in the app is relative to. */
export function DiliClock() {
  const t = useTranslations("topbar");
  const locale = useLocale();
  const tick = useSyncExternalStore(subscribe, getTick, getServerTick);

  return (
    <span
      className="hidden items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs text-muted-foreground xl:inline-flex"
      title={t("timezoneNote")}
    >
      <Clock className="size-3.5" aria-hidden />
      <span className="tabular font-medium text-foreground">{tick === null ? "--:--" : formatTime(new Date(), locale)}</span>
      <span>{APP_UTC_OFFSET_LABEL}</span>
    </span>
  );
}
