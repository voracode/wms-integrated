"use client";

import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { formatNumber } from "@/lib/format";

import { AXIS_TICK, ChartLegend, ChartTooltip, GRID_STROKE, SERIES_COLORS, SrTable } from "./chart-parts";

/** One day of a chart: `day` is the Dili calendar day, `label` / `tick` are its display forms; the rest are the series values. */
export type TimeSeriesPoint = Record<string, string | number> & { day: string; label: string; tick: string };

export interface TimeSeriesDefinition {
  key: string;
  label: string;
  /** Index into the theme's chart colours (0 = `--chart-1`). */
  color: number;
  dashed?: boolean;
}

/**
 * A value per day: lines (two or more series, compared) or bars (one series, for amounts). Axes stay on one scale, so
 * measures of a different kind go in separate charts. The numbers are also available as a visually hidden table.
 */
export function TimeSeriesChart({
  data,
  series,
  kind,
  caption,
  dayColumn,
  locale,
  integer = false,
  dots = false,
}: {
  data: TimeSeriesPoint[];
  series: TimeSeriesDefinition[];
  kind: "line" | "bar";
  /** Names the chart for assistive technology (also the caption of the hidden table). */
  caption: string;
  /** Header of the hidden table's first column. */
  dayColumn: string;
  locale: string;
  /** Whole numbers only (counts): no decimal ticks. */
  integer?: boolean;
  /** Mark every point (for sparse series, where a lone value would otherwise not show). */
  dots?: boolean;
}) {
  const format = (value: number) => formatNumber(value, locale, { maximumFractionDigits: integer ? 0 : 2 });
  const heading = (point: Record<string, unknown>) => String(point.label ?? "");
  const margin = { top: 8, right: 12, bottom: 0, left: 0 };
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke={GRID_STROKE} />
      <XAxis dataKey="tick" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: GRID_STROKE }} interval="preserveStartEnd" minTickGap={28} />
      <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={44} allowDecimals={!integer} tickFormatter={(value: number) => format(value)} />
      <Tooltip content={<ChartTooltip heading={heading} format={format} />} cursor={kind === "bar" ? { fill: "var(--muted)", opacity: 0.5 } : { stroke: GRID_STROKE }} />
    </>
  );

  return (
    <figure className="space-y-2">
      {series.length > 1 && <ChartLegend items={series.map((s) => ({ label: s.label, color: SERIES_COLORS[s.color % SERIES_COLORS.length]!, dashed: s.dashed }))} />}
      <div aria-hidden className="h-64 w-full overflow-hidden">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height: 256 }}>
          {kind === "line" ? (
            <LineChart data={data} margin={margin}>
              {axes}
              {series.map((s) => (
                <Line
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={SERIES_COLORS[s.color % SERIES_COLORS.length]}
                  strokeWidth={2}
                  strokeDasharray={s.dashed ? "5 4" : undefined}
                  dot={dots ? { r: 4, strokeWidth: 2, stroke: "var(--card)", fill: SERIES_COLORS[s.color % SERIES_COLORS.length] } : false}
                  activeDot={{ r: 4, stroke: "var(--card)", strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          ) : (
            <BarChart data={data} margin={margin} barCategoryGap={data.length > 60 ? 1 : "20%"}>
              {axes}
              {series.map((s) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  fill={SERIES_COLORS[s.color % SERIES_COLORS.length]}
                  radius={[3, 3, 0, 0]}
                  maxBarSize={28}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
      <SrTable
        caption={caption}
        columns={[dayColumn, ...series.map((s) => s.label)]}
        rows={data.map((point) => [point.label, ...series.map((s) => (point[s.key] === undefined ? "—" : format(Number(point[s.key]))))])}
      />
    </figure>
  );
}
