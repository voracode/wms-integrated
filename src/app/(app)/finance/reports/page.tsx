import { Download, FileSpreadsheet } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toDiliDateKey } from "@/lib/datetime";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { PERIOD_REPORTS, REPORT_PERMISSION, REPORT_TYPES } from "@/lib/reports/unit-exports";
import { getUnitScope } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("nav"))("unitReports") };
}

/** Per-unit Excel exports; the unit and warehouse switcher decides what goes in. */
export default async function UnitReportsPage() {
  const session = await requirePermission("analytics.view");
  const [t, units, warehouses] = await Promise.all([getTranslations("finance.reports"), getUnitScope(), getWarehouseScope()]);
  const today = toDiliDateKey(new Date());
  const monthStart = `${today.slice(0, 7)}-01`;
  const reports = REPORT_TYPES.filter((type) => can(session.user.role, REPORT_PERMISSION[type]));
  const scopeLabel = units.current ? units.current.name : t("allUnits");
  const warehouseLabel = warehouses.current ? warehouses.current.name : t("allWarehouses");

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={t("title")} description={t("description", { units: scopeLabel, warehouses: warehouseLabel })} />
      <div className="grid gap-4 sm:grid-cols-2">
        {reports.map((type) => {
          const period = PERIOD_REPORTS.includes(type);
          return (
            <Card key={type}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileSpreadsheet className="size-4 text-brand-teal" aria-hidden />
                  {t(`types.${type}.title`)}
                </CardTitle>
                <p className="text-sm text-muted-foreground">{t(`types.${type}.hint`)}</p>
              </CardHeader>
              <CardContent>
                <form action="/finance/reports/export" method="get" className="flex flex-wrap items-end gap-3">
                  <input type="hidden" name="type" value={type} />
                  {period && (
                    <>
                      <label className="space-y-1 text-xs text-muted-foreground">
                        <span>{t("from")}</span>
                        <Input type="date" name="from" defaultValue={monthStart} max={today} required className="w-40" />
                      </label>
                      <label className="space-y-1 text-xs text-muted-foreground">
                        <span>{t("to")}</span>
                        <Input type="date" name="to" defaultValue={today} max={today} required className="w-40" />
                      </label>
                    </>
                  )}
                  <Button type="submit" variant="outline">
                    <Download aria-hidden />
                    {t("download")}
                  </Button>
                </form>
              </CardContent>
            </Card>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{t("footnote")}</p>
    </div>
  );
}
