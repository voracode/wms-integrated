import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { ActionForm, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { createTransferRequestAction } from "../actions";
import { TransferLinesEditor } from "../transfer-lines-editor";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inventory.transfers"))("requestNew") };
}

/**
 * Ask another business unit for goods, in this unit's own SKUs. The goods come to the warehouse selected in the top
 * bar; the other unit maps the SKUs to its own, approves and ships.
 */
export default async function NewTransferRequestPage() {
  await requirePermission("inventory.transfer.manage");
  const [t, f, scope] = await Promise.all([getTranslations("inventory.transfers"), getTranslations("fields"), getWarehouseScope()]);

  if (!scope.current) {
    return (
      <div className="mx-auto max-w-xl space-y-4 pt-8 text-center">
        <p className="text-muted-foreground">{t("selectWarehouseRequest")}</p>
        <Button asChild variant="outline">
          <Link href="/inventory/transfers">{t("title")}</Link>
        </Button>
      </div>
    );
  }

  const sources = await getDb().warehouse.findMany({
    where: { isActive: true, businessUnitId: { not: scope.current.businessUnitId }, businessUnit: { isActive: true } },
    orderBy: [{ businessUnit: { code: "asc" } }, { name: "asc" }],
    select: { id: true, code: true, name: true, businessUnit: { select: { code: true } } },
  });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("requestNew")} description={t("requestDescription", { warehouse: scope.current.name })} back={{ href: "/inventory/transfers", label: t("title") }} />
      <ActionForm action={createTransferRequestAction} hidden={{ toWarehouseId: scope.current.id }} cancelHref="/inventory/transfers" submitLabel={t("requestSend")}>
        <FormSection title={t("sections.header")}>
          <FieldSelect
            name="fromWarehouseId"
            label={t("requestSource")}
            required
            options={sources.map((w) => ({ value: w.id, label: `${w.businessUnit.code} · ${w.code} — ${w.name}` }))}
            emptyLabel={t("chooseSource")}
            hint={t("requestSourceHint")}
          />
          <FieldTextarea name="notes" label={f("notes")} rows={2} className="sm:col-span-2" />
        </FormSection>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("sections.lines")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("requestLinesHint")}</p>
          </CardHeader>
          <CardContent>
            {/* The requester's own SKUs; the figure shown is what this warehouse already holds. */}
            <TransferLinesEditor fromWarehouseId={scope.current.id} />
          </CardContent>
        </Card>
      </ActionForm>
    </div>
  );
}
