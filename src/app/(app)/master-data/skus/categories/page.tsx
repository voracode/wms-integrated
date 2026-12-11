import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { TEMPERATURES } from "@/lib/master-data/schemas";
import { requirePermission } from "@/lib/rbac/guards";
import { categoryUnitWhere, getUnitScope, unitWhere } from "@/lib/unit-context";

import { createCategoryAction, toggleCategoryAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("skus"))("categories") };
}

export default async function CategoriesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("masterdata.manage");
  const [raw, t, f, tc, tTemp, tu, scope] = await Promise.all([
    searchParams,
    getTranslations("skus"),
    getTranslations("fields"),
    getTranslations("common"),
    getTranslations("temperature"),
    getTranslations("units"),
    getUnitScope(),
  ]);
  // Group-wide categories and those of the units in scope; the SKU count only counts SKUs in scope.
  const [categoryWhere, skuWhere] = await Promise.all([categoryUnitWhere(), unitWhere()]);
  const categories = await getDb().skuCategory.findMany({
    where: categoryWhere,
    orderBy: { code: "asc" },
    include: { businessUnit: { select: { code: true } }, _count: { select: { skus: { where: skuWhere } } } },
  });
  // A group-wide category is switched on and off for the whole group: only by someone who sees every unit.
  const mayToggle = (unitId: string | null) => unitId !== null || session.user.allBusinessUnits;
  const newCategoryScope = scope.current ? `${scope.current.code} — ${scope.current.name}` : tu("groupWide");

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={t("categories")} description={t("categoriesDescription")} back={{ href: "/master-data/skus", label: t("title") }} />
      <Notice searchParams={raw} />

      <Card className="gap-0 overflow-hidden py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{f("code")}</TableHead>
              <TableHead>{f("name")}</TableHead>
              <TableHead>{tu("unit")}</TableHead>
              <TableHead>{t("defaultTemperature")}</TableHead>
              <TableHead className="text-right">{t("columns.skus")}</TableHead>
              <TableHead>{tc("status")}</TableHead>
              <TableHead className="w-28" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {categories.map((category) => (
              <TableRow key={category.id}>
                <TableCell className="font-mono font-medium">{category.code}</TableCell>
                <TableCell>{category.name}</TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground">{category.businessUnit?.code ?? tu("groupWide")}</TableCell>
                <TableCell className="text-muted-foreground">{tTemp(category.defaultTemperatureClass)}</TableCell>
                <TableCell className="tabular text-right">{category._count.skus}</TableCell>
                <TableCell>
                  <StatusBadge status={category.isActive ? "ACTIVE" : "INACTIVE"} />
                </TableCell>
                <TableCell>
                  {mayToggle(category.businessUnitId) && (
                    <form action={toggleCategoryAction}>
                      <input type="hidden" name="id" value={category.id} />
                      <Button type="submit" variant="ghost" size="sm">
                        {category.isActive ? tc("deactivate") : tc("activate")}
                      </Button>
                    </form>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <ActionForm action={createCategoryAction} submitLabel={t("createCategory")}>
        <FormSection title={t("newCategory")} description={tu("newCategoryScope", { scope: newCategoryScope })} columns={3}>
          <Field name="code" label={f("code")} required maxLength={20} />
          <Field name="name" label={f("name")} required maxLength={80} />
          <FieldSelect name="defaultTemperatureClass" label={t("defaultTemperature")} required defaultValue="AMBIENT" options={TEMPERATURES.map((v) => ({ value: v, label: tTemp(v) }))} />
        </FormSection>
      </ActionForm>
    </div>
  );
}
