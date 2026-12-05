import type { LucideIcon } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import type { Tone } from "@/lib/status-tone";
import { TONE_CLASSES } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

/** The logo's three colours, used to tell tiles apart at a glance. */
const ACCENTS = {
  navy: { bar: "bg-brand-navy", chip: "bg-brand-navy/10 text-brand-navy" },
  teal: { bar: "bg-brand-teal", chip: "bg-brand-teal/12 text-brand-teal" },
  amber: { bar: "bg-brand-amber", chip: "bg-brand-amber/15 text-warning" },
} as const;

export type KpiAccent = keyof typeof ACCENTS;

/** A headline number. A warning or danger `tone` recolours the tile; otherwise it keeps its brand accent. */
export function KpiCard({
  icon: Icon, label, value, hint, accent = "navy", tone,
}: { icon: LucideIcon; label: string; value: string; hint?: string; accent?: KpiAccent; tone?: Tone }) {
  const colours = ACCENTS[accent];
  return (
    <Card className="relative gap-3 overflow-hidden py-5">
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-[3px]", tone === "danger" ? "bg-destructive" : tone === "warning" ? "bg-warning" : colours.bar)} />
      <CardHeader className="flex-row items-center justify-between gap-2 px-5">
        <CardDescription className="text-sm font-medium">{label}</CardDescription>
        <span className={cn("grid size-9 place-items-center rounded-lg", tone ? TONE_CLASSES[tone] : colours.chip)}>
          <Icon className="size-[18px]" aria-hidden />
        </span>
      </CardHeader>
      <CardContent className="space-y-1 px-5">
        <p className="tabular text-3xl font-semibold tracking-tight">{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}
