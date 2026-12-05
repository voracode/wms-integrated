import { Activity, AlertTriangle, Hash, Hourglass, ListChecks, Users, X } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isLaborActivity, getLaborReport, LABOR_ACTIVITIES } from "@/lib/analytics/labor";
import { parsePeriod } from "@/lib/analytics/period";
import { formatQuantity } from "@/lib/format";
import { requirePermission } from "@/lib/rbac/guards";
import { TONE_CLASSES } from "@/lib/status-tone";
import { getWarehouseScope } from "@/lib/warehouse-context";
import { isUuid } from "@/lib/validation";
import { cn } from "@/lib/utils";

import { dayLabel, dayTick } from "../_components/day";
import { figure } from "../_components/figures";
import { Metric } from "../_components/metric";
import { NoWarehouse } from "../_components/no-warehouse";
import { PeriodPicker } from "../_components/period-picker";
import { TimeSeriesChart, type TimeSeriesPoint } from "../_components/time-series-chart";

const BASE = "/analytics/labor";

type RawSearchParams = Record<string, string | string[] | undefined>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("laborKpis") };
}

export default async function LaborPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("labor.view");
  const raw = await searchParams;
  const [t, tActivity, locale, scope] = await Promise.all([getTranslations("analytics.labor"), getTranslations("laborActivity"), getLocale(), getWarehouseScope()]);
  if (scope.ids.length === 0) return <NoWarehouse />;

  const period = parsePeriod({ from: first(raw.from), to: first(raw.to) });
  const activityParam = first(raw.activity);
  const activity = isLaborActivity(activityParam) ? activityParam : undefined;
  const userParam = first(raw.user);
  const userId = isUuid(userParam) ? userParam : undefined;
  const report = await getLaborReport(scope.ids, period, { activity, userId });

  /** The page with some of its filters changed (the period always travels along). */
  const href = (changes: { user?: string | null }) => {
    const search = new URLSearchParams({ from: period.fromKey, to: period.toKey });
    if (activity) search.set("activity", activity);
    const nextUser = "user" in changes ? changes.user : userId;
    if (nextUser) search.set("user", nextUser);
    return `${BASE}?${search.toString()}`;
  };
  const keep: Record<string, string> = { ...(activity ? { activity } : {}), ...(userId ? { user: userId } : {}) };

  const rate = (value: number | null) => figure(value, locale, 1) ?? "—";
  const seconds = (value: number | null) => (value === null ? "—" : t("secondsValue", { value: figure(value, locale, 0) ?? "" }));
  const filteredPerson = userId ? report.byUser.find((user) => user.userId === userId) : undefined;

  const daily: TimeSeriesPoint[] = report.daily.map((point) => ({
    day: point.day,
    label: dayLabel(point.day, locale),
    tick: dayTick(point.day, locale),
    hours: point.hours,
    units: point.units,
  }));

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader title={t("title")} description={t("description", { warehouse: scope.current?.name ?? t("allWarehouses") })} className="mb-0" />

      <PeriodPicker basePath={BASE} period={period} keep={keep} />

      {/* Plain GET form, like the period: nothing here needs a script. */}
      <form method="get" action={BASE} className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
        <input type="hidden" name="from" value={period.fromKey} />
        <input type="hidden" name="to" value={period.toKey} />
        {userId && <input type="hidden" name="user" value={userId} />}
        <label className="grid min-w-52 flex-1 gap-1 text-xs font-medium text-muted-foreground sm:max-w-xs">
          {t("filters.activity")}
          <NativeSelect name="activity" defaultValue={activity ?? ""} className="text-foreground">
            <option value="">{t("filters.allActivities")}</option>
            {LABOR_ACTIVITIES.map((value) => (
              <option key={value} value={value}>{tActivity(value)}</option>
            ))}
          </NativeSelect>
        </label>
        <Button type="submit" variant="secondary">{t("filters.apply")}</Button>
        {userId && (
          <Button asChild variant="ghost">
            <Link href={href({ user: null })}>
              <X aria-hidden />
              {filteredPerson ? t("filters.clearPerson", { name: filteredPerson.name }) : t("filters.clearPersonUnknown")}
            </Link>
          </Button>
        )}
      </form>

      <section aria-label={t("sections.tiles")} className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric icon={ListChecks} accent="navy" label={t("tiles.tasks")} value={formatQuantity(report.totals.tasks, locale)} hint={t("hints.tasks")} empty="" />
        <Metric icon={Hourglass} accent="teal" label={t("tiles.hours")} value={rate(report.totals.hours)} hint={t("hints.hours")} empty="" />
        <Metric
          icon={AlertTriangle}
          accent="amber"
          tone={report.totals.errors > 0 ? "warning" : undefined}
          label={t("tiles.errors")}
          value={formatQuantity(report.totals.errors, locale)}
          hint={t("hints.errors")}
          empty=""
        />
        {activity && (
          <Metric
            icon={Activity}
            accent="teal"
            label={t("tiles.unitsPerHour", { activity: tActivity(activity) })}
            value={figure(report.totals.unitsPerHour, locale, 1)}
            hint={t("hints.unitsPerHour", { activity: tActivity(activity) })}
            empty={t("hints.unitsPerHourEmpty")}
          />
        )}
      </section>

      {report.totals.tasks === 0 ? (
        <Card className="gap-0 py-0">
          <EmptyState icon={Users} title={t("empty.title")} description={t("empty.description")} />
        </Card>
      ) : (
        <>
          <Card className="gap-3 py-5">
            <CardHeader className="px-5">
              <CardTitle className="text-base">{t("byActivity.title")}</CardTitle>
            </CardHeader>
            <CardContent className="px-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">{t("columns.activity")}</TableHead>
                    <TableHead className="text-right">{t("columns.tasks")}</TableHead>
                    <TableHead className="text-right">{t("columns.units")}</TableHead>
                    <TableHead className="text-right">{t("columns.hours")}</TableHead>
                    <TableHead className="text-right">{t("columns.unitsPerHour")}</TableHead>
                    <TableHead className="text-right">{t("columns.secondsPerTask")}</TableHead>
                    <TableHead className="pr-5 text-right">{t("columns.errorsPer100")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.byActivity.map((row) => (
                    <TableRow key={row.activity}>
                      <TableCell className="pl-5 font-medium">{tActivity(row.activity)}</TableCell>
                      <TableCell className="tabular text-right">{formatQuantity(row.tasks, locale)}</TableCell>
                      <TableCell className="tabular text-right">{formatQuantity(row.units, locale)}</TableCell>
                      <TableCell className="tabular text-right">{figure(row.hours, locale, 2)}</TableCell>
                      <TableCell className="tabular text-right">{rate(row.unitsPerHour)}</TableCell>
                      <TableCell className="tabular text-right">{seconds(row.secondsPerTask)}</TableCell>
                      <TableCell className="tabular pr-5 text-right">{rate(row.errorsPer100Units)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card className="gap-3 py-5">
            <CardHeader className="px-5">
              <CardTitle className="text-base">{t("byPerson.title")}</CardTitle>
              <CardDescription>{activity ? t("byPerson.hintActivity", { activity: tActivity(activity) }) : t("byPerson.hintAll")}</CardDescription>
            </CardHeader>
            <CardContent className="px-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">{t("columns.person")}</TableHead>
                    <TableHead>{t("columns.employeeCode")}</TableHead>
                    <TableHead className="text-right">{t("columns.tasks")}</TableHead>
                    {activity && <TableHead className="text-right">{t("columns.units")}</TableHead>}
                    <TableHead className="text-right">{t("columns.hours")}</TableHead>
                    {activity ? (
                      <>
                        <TableHead className="text-right">{t("columns.unitsPerHour")}</TableHead>
                        <TableHead className="pr-5 text-right">{t("columns.errorsPer100")}</TableHead>
                      </>
                    ) : (
                      <>
                        <TableHead className="text-right">{t("columns.errors")}</TableHead>
                        <TableHead className="pr-5">{t("columns.activities")}</TableHead>
                      </>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.byUser.map((row) => (
                    <TableRow key={row.userId}>
                      <TableCell className="pl-5">
                        <span className="inline-flex items-center gap-2">
                          {userId === row.userId ? (
                            <span className="font-medium">{row.name}</span>
                          ) : (
                            <Link href={href({ user: row.userId })} className="font-medium text-primary underline-offset-4 hover:underline">
                              {row.name}
                              <span className="sr-only"> — {t("byPerson.filterTo")}</span>
                            </Link>
                          )}
                          {!row.isActive && (
                            <Badge variant="outline" className={cn("px-1.5 py-0 text-[11px]", TONE_CLASSES.neutral)}>
                              {t("inactive")}
                            </Badge>
                          )}
                        </span>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{row.employeeCode ?? "—"}</TableCell>
                      <TableCell className="tabular text-right">{formatQuantity(row.tasks, locale)}</TableCell>
                      {activity && <TableCell className="tabular text-right">{formatQuantity(row.units, locale)}</TableCell>}
                      <TableCell className="tabular text-right">{figure(row.hours, locale, 2)}</TableCell>
                      {activity ? (
                        <>
                          <TableCell className="tabular text-right">{rate(row.unitsPerHour)}</TableCell>
                          <TableCell className="tabular pr-5 text-right">{rate(row.errorsPer100Units)}</TableCell>
                        </>
                      ) : (
                        <>
                          <TableCell className="tabular text-right">{formatQuantity(row.errors, locale)}</TableCell>
                          <TableCell className="pr-5 text-xs text-muted-foreground">
                            {LABOR_ACTIVITIES.filter((a) => row.activities[a]).map((a) => `${tActivity(a)} (${formatQuantity(row.activities[a]?.tasks ?? 0, locale)})`).join(", ")}
                          </TableCell>
                        </>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
            <p className="px-5 text-xs text-muted-foreground">{t("byPerson.note")}</p>
          </Card>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="gap-3 py-5">
              <CardHeader className="px-5">
                <CardTitle className="text-base">{t("charts.hours")}</CardTitle>
              </CardHeader>
              <CardContent className="px-5">
                <TimeSeriesChart
                  data={daily}
                  kind="bar"
                  series={[{ key: "hours", label: t("charts.hoursSeries"), color: 1 }]}
                  caption={t("charts.hoursCaption")}
                  dayColumn={t("charts.day")}
                  locale={locale}
                />
              </CardContent>
            </Card>
            {activity ? (
              <Card className="gap-3 py-5">
                <CardHeader className="px-5">
                  <CardTitle className="text-base">{t("charts.units", { activity: tActivity(activity) })}</CardTitle>
                </CardHeader>
                <CardContent className="px-5">
                  <TimeSeriesChart
                    data={daily}
                    kind="bar"
                    series={[{ key: "units", label: t("charts.unitsSeries"), color: 0 }]}
                    caption={t("charts.unitsCaption", { activity: tActivity(activity) })}
                    dayColumn={t("charts.day")}
                    locale={locale}
                  />
                </CardContent>
              </Card>
            ) : (
              <Card className="gap-3 py-5">
                <CardHeader className="px-5">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Hash className="size-4 text-brand-teal" aria-hidden />
                    {t("charts.unitsLockedTitle")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-5 text-sm text-muted-foreground">{t("hints.pickActivity")}</CardContent>
              </Card>
            )}
          </div>
        </>
      )}

      <Card className="gap-2 py-5">
        <CardHeader className="px-5">
          <CardTitle className="text-base">{t("how.title")}</CardTitle>
        </CardHeader>
        <CardContent className="px-5">
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>{t("how.counts")}</li>
            <li>{t("how.timed")}</li>
            <li>{t("how.errors")}</li>
            <li>{t("how.comparable")}</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
