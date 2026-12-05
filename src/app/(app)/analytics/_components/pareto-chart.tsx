"use client";

import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { formatNumber } from "@/lib/format";

import { AXIS_TICK, ChartTooltip, GRID_STROKE, SERIES_COLORS, SrTable } from "./chart-parts";

export interface ParetoPoint {
  rank: number;
  /** Cumulative share of the consumption value up to this SKU, 0–100. */
  cumulative: number;
  code: string;
}

const MAX_POINTS = 240;

/** A curve of a thousand SKUs needs no more than a few hundred points: keep an even sample plus the first and last. */
function sample(points: ParetoPoint[]): ParetoPoint[] {
  if (points.length <= MAX_POINTS) return points;
  const step = Math.ceil(points.length / MAX_POINTS);
  return points.filter((_, index) => index === 0 || index === points.length - 1 || index % step === 0);
}

/**
 * The Pareto curve: SKUs ranked by consumption value on the x axis, the running share of the total on the y axis, with
 * the class A and class B cut-offs as dashed lines. A summary table stands in for the drawing for assistive technology.
 */
export function ParetoChart({
  points,
  thresholds,
  labels,
  locale,
}: {
  points: ParetoPoint[];
  thresholds: { a: number; b: number };
  labels: { caption: string; a: string; b: string; rank: string; cumulative: string; sku: string; xAxis: string };
  locale: string;
}) {
  const data = sample(points);
  const percent = (value: number) => `${formatNumber(value, locale, { maximumFractionDigits: 1 })}%`;
  const heading = (point: Record<string, unknown>) => `${labels.rank} ${formatNumber(Number(point.rank), locale)} · ${String(point.code ?? "")}`;
  const last = points[points.length - 1];

  return (
    <figure className="space-y-2">
      <div aria-hidden className="h-72 w-full overflow-hidden">
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 640, height: 288 }}>
          <LineChart data={data} margin={{ top: 12, right: 16, bottom: 20, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis
              type="number"
              dataKey="rank"
              domain={[1, Math.max(2, points.length)]}
              allowDecimals={false}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={{ stroke: GRID_STROKE }}
              tickFormatter={(value: number) => formatNumber(value, locale)}
              label={{ value: labels.xAxis, position: "insideBottom", offset: -12, fill: "var(--muted-foreground)", fontSize: 12 }}
            />
            <YAxis
              domain={[0, 100]}
              ticks={[0, 20, 40, 60, 80, 100]}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={48}
              tickFormatter={(value: number) => `${formatNumber(value, locale)}%`}
            />
            <ReferenceLine y={thresholds.a} stroke="var(--muted-foreground)" strokeDasharray="5 4" label={{ value: labels.a, position: "insideBottomRight", fill: "var(--muted-foreground)", fontSize: 12 }} />
            <ReferenceLine y={thresholds.b} stroke="var(--muted-foreground)" strokeDasharray="5 4" label={{ value: labels.b, position: "insideBottomRight", fill: "var(--muted-foreground)", fontSize: 12 }} />
            <Tooltip content={<ChartTooltip heading={heading} format={percent} />} cursor={{ stroke: GRID_STROKE }} />
            <Line
              type="monotone"
              dataKey="cumulative"
              name={labels.cumulative}
              stroke={SERIES_COLORS[0]}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, stroke: "var(--card)", strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <SrTable
        caption={labels.caption}
        columns={[labels.rank, labels.sku, labels.cumulative]}
        rows={[
          ...(points[0] ? [[formatNumber(points[0].rank, locale), points[0].code, percent(points[0].cumulative)]] : []),
          ...(last && last !== points[0] ? [[formatNumber(last.rank, locale), last.code, percent(last.cumulative)]] : []),
          [labels.a, "", percent(thresholds.a)],
          [labels.b, "", percent(thresholds.b)],
        ]}
      />
    </figure>
  );
}
