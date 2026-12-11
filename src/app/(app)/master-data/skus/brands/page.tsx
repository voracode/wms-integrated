import type { Metadata } from "next";
import Image from "next/image";
import { getTranslations } from "next-intl/server";

import { ActionForm, Field } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { UnitField } from "@/components/forms/unit-field";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { unitWhere } from "@/lib/unit-context";

import { createBrandAction, toggleBrandAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("brands"))("title") };
}

/** The brands of the units in scope, with how many SKUs carry each. */
export default async function BrandsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePermission("masterdata.manage");
  const [raw, t, f, tc, tu] = await Promise.all([searchParams, getTranslations("brands"), getTranslations("fields"), getTranslations("common"), getTranslations("units")]);
  const brands = await getDb().brand.findMany({
    where: await unitWhere(),
    orderBy: [{ businessUnit: { code: "asc" } }, { name: "asc" }],
    include: { businessUnit: { select: { code: true } }, _count: { select: { skus: true } } },
  });

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={t("title")} description={t("description")} back={{ href: "/master-data/skus", label: (await getTranslations("skus"))("title") }} />
      <Notice searchParams={raw} />

      <Card className="gap-0 overflow-hidden py-0">
        {brands.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12" />
                <TableHead>{f("name")}</TableHead>
                <TableHead>{f("code")}</TableHead>
                <TableHead>{tu("unit")}</TableHead>
                <TableHead className="text-right">{t("skus")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
                <TableHead className="w-28" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {brands.map((brand) => (
                <TableRow key={brand.id}>
                  <TableCell>
                    {brand.logoUrl ? (
                      <Image src={brand.logoUrl} alt="" width={28} height={28} className="size-7 max-w-none rounded object-contain" unoptimized={brand.logoUrl.startsWith("https://")} />
                    ) : (
                      <span aria-hidden className="block size-7 rounded bg-muted" />
                    )}
                  </TableCell>
                  <TableCell className="font-medium">{brand.name}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{brand.code}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{brand.businessUnit.code}</TableCell>
                  <TableCell className="tabular text-right">{brand._count.skus}</TableCell>
                  <TableCell>
                    <StatusBadge status={brand.isActive ? "ACTIVE" : "INACTIVE"} />
                  </TableCell>
                  <TableCell>
                    <form action={toggleBrandAction}>
                      <input type="hidden" name="id" value={brand.id} />
                      <Button type="submit" variant="ghost" size="sm">
                        {brand.isActive ? tc("deactivate") : tc("activate")}
                      </Button>
                    </form>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <ActionForm action={createBrandAction} submitLabel={t("create")}>
        <FormSection title={t("new")} description={t("newDescription")}>
          <UnitField className="sm:col-span-2" />
          <Field name="name" label={f("name")} required maxLength={120} hint={t("nameHint")} />
          <Field name="logoUrl" label={t("logo")} maxLength={300} hint={t("logoHint")} />
        </FormSection>
      </ActionForm>
    </div>
  );
}
