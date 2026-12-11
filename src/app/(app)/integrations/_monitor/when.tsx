import { useLocale, useTranslations } from "next-intl";

import { formatDateTime, formatDuration } from "@/lib/datetime";

/**
 * A moment as the Dili wall-clock time with how far away it is underneath ("in 4m", "2h 05m ago"). `now` is passed
 * in so every cell of one page agrees on what "now" is.
 */
export function When({ at, now }: { at: Date | null | undefined; now: Date }) {
  const t = useTranslations("hub.time");
  const locale = useLocale();
  if (!at) return <span className="text-muted-foreground">—</span>;

  const diff = at.getTime() - now.getTime();
  const time = formatDuration(diff);
  return (
    <span>
      <span className="tabular">{formatDateTime(at, locale)}</span>
      <span className="block text-xs text-muted-foreground">{diff >= 0 ? t("in", { time }) : t("ago", { time })}</span>
    </span>
  );
}
