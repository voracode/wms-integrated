"use client";

import type { ReactNode } from "react";

/**
 * Pieces shared by the analytics charts. Colours are the theme's own CSS variables (`--chart-1…5`, `--border`,
 * `--muted-foreground`), so every chart follows the light / dark switch without any script.
 */

export const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"] as const;

export const AXIS_TICK = { fill: "var(--muted-foreground)", fontSize: 12 } as const;
export const GRID_STROKE = "var(--border)";

interface TooltipEntry {
  name?: string | number;
  value?: unknown;
  color?: string;
  dataKey?: string | number;
  payload?: Record<string, unknown>;
}

/** Hover card shared by every chart: a heading and one row per series, in the page's own text colours. */
export function ChartTooltip({
  active,
  payload,
  label,
  heading,
  format,
}: {
  active?: boolean;
  payload?: readonly TooltipEntry[];
  label?: string | number;
  heading?: (point: Record<string, unknown>, label: string | number | undefined) => string;
  format: (value: number, key: string) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload ?? {};
  return (
    <div className="rounded-lg border bg-card px-3 py-2 text-xs text-card-foreground shadow-md">
      <p className="mb-1 font-medium">{heading ? heading(point, label) : String(label ?? "")}</p>
      <ul className="space-y-0.5">
        {payload.map((entry) => (
          <li key={String(entry.dataKey ?? entry.name)} className="flex items-center gap-2">
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} />
            <span className="text-muted-foreground">{entry.name}</span>
            <span className="tabular ml-auto pl-3 font-medium">{typeof entry.value === "number" ? format(entry.value, String(entry.dataKey ?? "")) : "—"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A legend in plain HTML (so it is read by screen readers and wraps on a phone). Only for charts with two or more series. */
export function ChartLegend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="inline-block w-4 border-t-2"
            style={{ borderColor: item.color, borderTopStyle: item.dashed ? "dashed" : "solid" }}
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** The data behind a chart as a table that only assistive technology sees; the drawing itself is hidden from it. */
export function SrTable({ caption, columns, rows }: { caption: string; columns: string[]; rows: ReactNode[][] }) {
  return (
    // The wrapper holds the table inside the 1px clip box: a table ignores `overflow` itself, and its cells would
    // otherwise widen the page on a phone.
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (cellIndex === 0 ? <th key={cellIndex} scope="row">{cell}</th> : <td key={cellIndex}>{cell}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
