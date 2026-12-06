import type { LucideIcon } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { rise } from "@/lib/motion";
import type { Tone } from "@/lib/status-tone";
import { TONE_CLASSES } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

/** The logo's three colours, used to tell tiles apart at a glance. `tint` is the soft gradient of the rich tile. */
export const KPI_ACCENTS = {
  navy: { bar: "bg-brand-navy", chip: "bg-brand-navy/10 text-brand-navy", tint: "from-brand-navy/[0.08]" },
  teal: { bar: "bg-brand-teal", chip: "bg-brand-teal/12 text-brand-teal", tint: "from-brand-teal/[0.10]" },
  amber: { bar: "bg-brand-amber", chip: "bg-brand-amber/15 text-warning", tint: "from-brand-amber/[0.12]" },
} as const;

export type KpiAccent = keyof typeof KPI_ACCENTS;

/**
 * A headline number. A warning or danger `tone` recolours the tile; otherwise it keeps its brand accent.
 * `rich` gives the dashboard look: a soft gradient, a larger figure, a faint icon in the corner, a lift on hover and
 * a rise-in entrance (`index` sets its turn).
 */
export function KpiCard({
  icon: Icon, label, value, hint, accent = "navy", tone, rich = false, index,
}: { icon: LucideIcon; label: string; value: string; hint?: string; accent?: KpiAccent; tone?: Tone; rich?: boolean; index?: number }) {
  const colours = KPI_ACCENTS[accent];
  return (
    <Card
      style={rich && index !== undefined ? rise(index) : undefined}
      className={cn(
        "relative gap-3 overflow-hidden py-5",
        rich && "dash-rise bg-gradient-to-br to-card transition hover:-translate-y-0.5 hover:shadow-md",
        rich && (tone === "danger" ? "from-destructive/[0.08]" : tone === "warning" ? "from-warning/[0.10]" : colours.tint),
      )}
    >
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-[3px]", tone === "danger" ? "bg-destructive" : tone === "warning" ? "bg-warning" : colours.bar)} />
      {rich && <Icon aria-hidden className="pointer-events-none absolute -right-4 -bottom-5 size-24 text-foreground opacity-[0.05]" strokeWidth={1.25} />}
      {/* "flex" is needed: CardHeader is a grid, and flex-row alone leaves the icon on a second row. */}
      <CardHeader className="flex flex-row items-center justify-between gap-2 px-5">
        <CardDescription className="text-sm font-medium">{label}</CardDescription>
        <span className={cn("grid size-9 place-items-center rounded-lg", rich && "ring-1 ring-current/10", tone ? TONE_CLASSES[tone] : colours.chip)}>
          <Icon className="size-[18px]" aria-hidden />
        </span>
      </CardHeader>
      <CardContent className={cn("space-y-1 px-5", rich && "relative")}>
        <p className={cn("tabular font-semibold tracking-tight", rich ? "text-4xl" : "text-3xl")}>{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}
