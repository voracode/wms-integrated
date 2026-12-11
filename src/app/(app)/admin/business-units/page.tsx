import { ArrowRightLeft, Plus } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { UnitLogo } from "@/components/shell/unit-switcher";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";

const BASE = "/admin/business-units";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminUnits"))("title") };
}

/** The companies of the group, with what each owns. Only group administrators reach this page (see the page guard). */
export default async function BusinessUnitsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("settings.manage");
  const [raw, t, f, tc] = await Promise.all([searchParams, getTranslations("adminUnits"), getTranslations("fields"), getTranslations("common")]);
  const groupAdmin = session.user.allBusinessUnits;
  const units = await getDb().businessUnit.findMany({
    where: groupAdmin ? {} : { id: { in: session.user.businessUnitIds } },
    orderBy: [{ isDefault: "desc" }, { code: "asc" }],
    include: { _count: { select: { warehouses: true, skus: true, suppliers: true, salesChannels: true, brands: true } } },
  });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          groupAdmin && (
            <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href={`${BASE}/move`}>
                <ArrowRightLeft aria-hidden />
                {t("move.open")}
              </Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href={`${BASE}/new`}>
                <Plus aria-hidden />
                {t("new")}
              </Link>
            </Button>
            </div>
          )
        }
      />
      <Notice searchParams={raw} />

      <Card className="gap-0 overflow-hidden py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-12" />
              <TableHead>{f("code")}</TableHead>
              <TableHead>{f("name")}</TableHead>
              <TableHead>{t("legalName")}</TableHead>
              <TableHead className="text-right">{t("counts.warehouses")}</TableHead>
              <TableHead className="text-right">{t("counts.skus")}</TableHead>
              <TableHead className="text-right">{t("counts.suppliers")}</TableHead>
              <TableHead className="text-right">{t("counts.channels")}</TableHead>
              <TableHead className="text-right">{t("counts.brands")}</TableHead>
              <TableHead>{tc("status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {units.map((unit) => (
              <TableRow key={unit.id}>
                <TableCell>
                  <UnitLogo unit={unit} className="size-7 max-w-none" />
                </TableCell>
                <TableCell className="font-mono font-medium">
                  {groupAdmin ? (
                    <Link href={`${BASE}/${unit.id}`} className="text-primary hover:underline">
                      {unit.code}
                    </Link>
                  ) : (
                    unit.code
                  )}
                </TableCell>
                <TableCell>
                  {unit.name} {unit.isDefault && <Badge variant="outline" className="ml-1">{t("default")}</Badge>}
                </TableCell>
                <TableCell className="text-muted-foreground">{unit.legalName}</TableCell>
                <TableCell className="tabular text-right">{unit._count.warehouses}</TableCell>
                <TableCell className="tabular text-right">{unit._count.skus}</TableCell>
                <TableCell className="tabular text-right">{unit._count.suppliers}</TableCell>
                <TableCell className="tabular text-right">{unit._count.salesChannels}</TableCell>
                <TableCell className="tabular text-right">{unit._count.brands}</TableCell>
                <TableCell>
                  <StatusBadge status={unit.isActive ? "ACTIVE" : "INACTIVE"} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}
