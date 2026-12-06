import type { ReactNode } from "react";

export interface BarListItem {
  key: string;
  primary: ReactNode;
  secondary?: ReactNode;
  value: number;
  /** The value as text: the number is the truth, the bar only helps comparing. */
  valueText: string;
}

/**
 * A ranked list with a proportional bar behind every row. Plain HTML, so it is read in order by screen readers (the
 * figures are text, not only length) and wraps on a phone.
 */
export function BarList({ items, label }: { items: BarListItem[]; label: string }) {
  const max = Math.max(0, ...items.map((item) => item.value));
  return (
    <ol aria-label={label} className="space-y-3">
      {items.map((item, index) => {
        const width = max > 0 && item.value > 0 ? Math.max(2, (item.value / max) * 100) : 0;
        return (
          <li key={item.key} className="flex items-start gap-3">
            {/* The rank is already given by the list order; the number is only a visual cue. */}
            <span aria-hidden className="tabular mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">
                  {item.primary}
                  {item.secondary && <span className="text-muted-foreground"> · {item.secondary}</span>}
                </span>
                <span className="tabular shrink-0 font-medium">{item.valueText}</span>
              </div>
              <div aria-hidden className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-gradient-to-r from-chart-1 to-chart-2" style={{ width: `${width}%` }} />
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
