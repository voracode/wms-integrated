import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { describeMinutes, minutesToDue, slaState, type SlaState } from "@/lib/outbound/sla";
import { TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

type SlaTone = Extract<Tone, "success" | "warning" | "danger">;
const TONE: Record<SlaState, SlaTone> = { OK: "success", AT_RISK: "warning", BREACHED: "danger" };
const DOT: Record<SlaTone, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-destructive" };

const SHIPPED = ["SHIPPED", "DELIVERED", "RETURNED"];

interface Props {
  dueAt: Date;
  now: Date;
  atRiskMinutes: number;
  status: string;
  shippedAt: Date | null;
  className?: string;
}

/**
 * The ship-by promise of an order, worded for the queue: a live countdown while the order is open ("Due in 2 h 15 min",
 * "Overdue 45 min", coloured by state), met/missed once it has shipped, nothing for a cancelled order.
 * Colour is never the only signal: the state is also written out for screen readers.
 */
export function SlaIndicator({ dueAt, now, atRiskMinutes, status, shippedAt, className }: Props) {
  const t = useTranslations("outbound.sla");

  if (status === "CANCELLED") return <span className="text-muted-foreground">—</span>;

  if (SHIPPED.includes(status)) {
    if (!shippedAt) return <span className="text-muted-foreground">—</span>;
    const met = shippedAt.getTime() <= dueAt.getTime();
    const tone = met ? "success" : "danger";
    return (
      <Badge variant="outline" className={cn("gap-1.5 font-medium whitespace-nowrap", TONE_CLASSES[tone], className)}>
        <span className={cn("size-1.5 rounded-full", DOT[tone])} aria-hidden />
        {met ? t("met") : t("missed")}
      </Badge>
    );
  }

  const state = slaState(dueAt, now, atRiskMinutes);
  const tone = TONE[state];
  const minutes = minutesToDue(dueAt, now);
  const { hours, minutes: rest } = describeMinutes(minutes);
  const label =
    minutes >= 0
      ? hours > 0
        ? t("dueInHours", { hours, minutes: rest })
        : t("dueInMinutes", { minutes: rest })
      : hours > 0
        ? t("overdueHours", { hours, minutes: rest })
        : t("overdueMinutes", { minutes: rest });

  return (
    <Badge variant="outline" className={cn("tabular gap-1.5 font-medium whitespace-nowrap", TONE_CLASSES[tone], className)}>
      <span className={cn("size-1.5 rounded-full", DOT[tone])} aria-hidden />
      <span className="sr-only">{t(state === "OK" ? "ok" : state === "AT_RISK" ? "atRisk" : "breached")}: </span>
      {label}
    </Badge>
  );
}
