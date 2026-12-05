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
      {items.map((item) => {
        const width = max > 0 && item.value > 0 ? Math.max(2, (item.value / max) * 100) : 0;
        return (
          <li key={item.key}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">
                {item.primary}
                {item.secondary && <span className="text-muted-foreground"> · {item.secondary}</span>}
              </span>
              <span className="tabular shrink-0 font-medium">{item.valueText}</span>
            </div>
            <div aria-hidden className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-chart-1" style={{ width: `${width}%` }} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
