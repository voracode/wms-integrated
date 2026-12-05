import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { ActionForm, FieldCheckbox, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getDb } from "@/lib/db";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { createTransferAction } from "../actions";
import { TransferLinesEditor } from "../transfer-lines-editor";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inventory.transfers"))("new") };
}

export default async function NewTransferPage() {
  await requirePermission("inventory.transfer.manage");
  const [t, f, scope] = await Promise.all([getTranslations("inventory.transfers"), getTranslations("fields"), getWarehouseScope()]);

  // A transfer leaves ONE warehouse: the one selected in the top bar.
  if (!scope.current) {
    return (
      <div className="mx-auto max-w-xl space-y-4 pt-8 text-center">
        <p className="text-muted-foreground">{t("selectWarehouse")}</p>
        <Button asChild variant="outline">
          <Link href="/inventory/transfers">{t("title")}</Link>
        </Button>
      </div>
    );
  }

  const destinations = await getDb().warehouse.findMany({
    where: { isActive: true, id: { not: scope.current.id } },
    orderBy: { name: "asc" },
    select: { id: true, code: true, name: true },
  });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription", { warehouse: scope.current.name })} back={{ href: "/inventory/transfers", label: t("title") }} />
      <ActionForm action={createTransferAction} hidden={{ fromWarehouseId: scope.current.id }} cancelHref="/inventory/transfers" submitLabel={t("create")}>
        <FormSection title={t("sections.header")}>
          <FieldSelect
            name="toWarehouseId"
            label={t("destination")}
            required
            options={destinations.map((w) => ({ value: w.id, label: `${w.code} — ${w.name}` }))}
            emptyLabel={t("chooseDestination")}
          />
          <FieldTextarea name="notes" label={f("notes")} rows={2} className="sm:col-span-2" />
          <FieldCheckbox name="submit" label={t("submitNow")} hint={t("submitNowHint")} defaultChecked className="sm:col-span-2" />
        </FormSection>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("sections.lines")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("linesHint")}</p>
          </CardHeader>
          <CardContent>
            <TransferLinesEditor fromWarehouseId={scope.current.id} />
          </CardContent>
        </Card>
      </ActionForm>
    </div>
  );
}
