import type { ComponentProps, ReactNode } from "react";

import { KpiCard } from "@/components/data/kpi-card";

type KpiProps = ComponentProps<typeof KpiCard>;

/**
 * A KPI tile whose figure may not exist. A metric with nothing to divide by shows "—" and says why (`empty`), instead of
 * a misleading 0 or NaN; otherwise it shows its value with an optional `hint`.
 */
export function Metric({ value, hint, empty, ...rest }: Omit<KpiProps, "value" | "hint"> & { value: string | null; hint?: string; empty: string }) {
  return <KpiCard {...rest} value={value ?? "—"} hint={value === null ? empty : hint} />;
}

/** A titled group of tiles. */
export function MetricSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{children}</div>
    </section>
  );
}
