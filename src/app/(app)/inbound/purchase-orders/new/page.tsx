import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { ActionForm, Field, FieldCheckbox, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { createPurchaseOrderAction } from "../actions";
import { PoLinesEditor } from "../po-lines-editor";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbound.po"))("new") };
}

export default async function NewPurchaseOrderPage() {
  await requirePermission("inbound.po.manage");
  const [t, f, scope] = await Promise.all([getTranslations("inbound.po"), getTranslations("fields"), getWarehouseScope()]);

  // A PO is raised for ONE warehouse: the one selected in the top bar.
  if (!scope.current) {
    return (
      <div className="mx-auto max-w-xl space-y-4 pt-8 text-center">
        <p className="text-muted-foreground">{t("selectWarehouse")}</p>
        <Button asChild variant="outline">
          <Link href="/inbound/purchase-orders">{t("title")}</Link>
        </Button>
      </div>
    );
  }

  // Only the suppliers of the warehouse's unit (in group mode the switcher alone would offer every unit's).
  const suppliers = await getDb().supplier.findMany({ where: { isActive: true, businessUnitId: scope.current.businessUnitId }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true } });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription", { warehouse: scope.current.name })} back={{ href: "/inbound/purchase-orders", label: t("title") }} />
      <ActionForm action={createPurchaseOrderAction} hidden={{ warehouseId: scope.current.id }} cancelHref="/inbound/purchase-orders" submitLabel={t("create")}>
        <FormSection title={t("sections.header")}>
          <FieldSelect name="supplierId" label={t("supplier")} required options={suppliers.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }))} emptyLabel={t("chooseSupplier")} />
          <Field name="expectedDate" type="date" label={t("expectedDate")} hint={t("expectedDateHint")} />
          <FieldTextarea name="notes" label={f("notes")} rows={2} className="sm:col-span-2" />
          <FieldCheckbox name="release" label={t("releaseNow")} hint={t("releaseNowHint")} defaultChecked className="sm:col-span-2" />
        </FormSection>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("sections.lines")}</CardTitle>
          </CardHeader>
          <CardContent>
            <PoLinesEditor />
          </CardContent>
        </Card>
      </ActionForm>
    </div>
  );
}
