import { CalendarRange } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PERIOD_PRESETS, presetPeriod, type Period } from "@/lib/analytics/period";
import { toDiliDateKey } from "@/lib/datetime";
import { rise } from "@/lib/motion";

import { dayLabel } from "./day";

const href = (basePath: string, keep: Record<string, string>, from: string, to: string) => {
  const search = new URLSearchParams({ ...keep, from, to });
  return `${basePath}?${search.toString()}`;
};

/**
 * Preset buttons (last 7 / 30 / 90 / 365 days) and a plain GET form with two dates. The URL is the only state, so a
 * period can be bookmarked or shared, and nothing here needs a script. `keep` carries the page's other filters across.
 */
export async function PeriodPicker({ basePath, period, keep = {} }: { basePath: string; period: Period; keep?: Record<string, string> }) {
  const [t, locale] = await Promise.all([getTranslations("analytics.period"), getLocale()]);
  const now = new Date();
  const today = toDiliDateKey(now);

  return (
    <section
      aria-label={t("label")}
      style={rise(1)}
      className="dash-rise space-y-3 rounded-xl border bg-gradient-to-br from-brand-teal/[0.06] to-card p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="grid size-7 place-items-center rounded-lg bg-brand-teal/12 text-brand-teal">
          <CalendarRange className="size-4" aria-hidden />
        </span>
        <p className="text-sm font-medium">{t("label")}</p>
        <p className="tabular text-sm text-muted-foreground">
          {t("range", { from: dayLabel(period.fromKey, locale), to: dayLabel(period.toKey, locale) })} · {t("days", { days: period.days })}
        </p>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <ul className="flex flex-wrap gap-2">
          {PERIOD_PRESETS.map((days) => {
            const preset = presetPeriod(days, now);
            const active = preset.fromKey === period.fromKey && preset.toKey === period.toKey;
            return (
              <li key={days}>
                <Button asChild variant={active ? "default" : "outline"} size="sm" className="min-h-9">
                  <Link href={href(basePath, keep, preset.fromKey, preset.toKey)} aria-current={active ? "true" : undefined}>
                    {t("preset", { days })}
                  </Link>
                </Button>
              </li>
            );
          })}
        </ul>

        <form method="get" action={basePath} className="flex flex-wrap items-end gap-2">
          {Object.entries(keep).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <label className="grid gap-1 text-xs font-medium text-muted-foreground">
            {t("from")}
            <Input type="date" name="from" defaultValue={period.fromKey} max={today} required className="w-40 text-foreground" />
          </label>
          <label className="grid gap-1 text-xs font-medium text-muted-foreground">
            {t("to")}
            <Input type="date" name="to" defaultValue={period.toKey} max={today} required className="w-40 text-foreground" />
          </label>
          <Button type="submit" variant="secondary">
            {t("apply")}
          </Button>
        </form>
      </div>
      <p className="text-xs text-muted-foreground">{t("note")}</p>
    </section>
  );
}
