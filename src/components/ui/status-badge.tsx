import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { DEFAULT_SLA_AT_RISK_MS, formatDuration, getSlaStatus, type DateInput } from "@/lib/datetime";
import { isStatusKey, statusTone, TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

const DOT: Record<Tone, string> = {
  neutral: "bg-muted-foreground",
  progress: "bg-brand-teal",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
};

/**
 * High-contrast semantic badge for any workflow status (EXPECTED, QC_PASSED,
 * PUTAWAY, PICKING, PACKED, SHIPPED, RMA_PENDING …). Label is translated; colour
 * comes from the status's tone, plus a dot so colour is never the only signal.
 */
export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const t = useTranslations("status");
  const tone = statusTone(status);

  return (
    <Badge variant="outline" className={cn("gap-1.5 font-medium whitespace-nowrap", TONE_CLASSES[tone], className)}>
      <span className={cn("size-1.5 rounded-full", DOT[tone])} aria-hidden />
      {isStatusKey(status) ? t(status) : status}
    </Badge>
  );
}

const SLA_TONE = { ON_TRACK: "success", AT_RISK: "warning", BREACHED: "danger" } as const;

/** Ship-by countdown: "3h 05m left" / "1h 20m overdue", coloured by SLA state. */
export function SlaBadge({
  dueAt,
  now,
  atRiskMs = DEFAULT_SLA_AT_RISK_MS,
  className,
}: {
  dueAt: DateInput;
  now?: DateInput;
  atRiskMs?: number;
  className?: string;
}) {
  const t = useTranslations("sla");
  const sla = getSlaStatus(dueAt, now, atRiskMs);
  const tone = SLA_TONE[sla.state];
  const time = formatDuration(sla.remainingMs);

  return (
    <Badge variant="outline" className={cn("gap-1.5 font-medium whitespace-nowrap tabular", TONE_CLASSES[tone], className)}>
      <span className={cn("size-1.5 rounded-full", DOT[tone])} aria-hidden />
      <span className="sr-only">{t(sla.state === "ON_TRACK" ? "onTrack" : sla.state === "AT_RISK" ? "atRisk" : "breached")}: </span>
      {sla.remainingMs < 0 ? t("overdue", { time }) : t("remaining", { time })}
    </Badge>
  );
}
