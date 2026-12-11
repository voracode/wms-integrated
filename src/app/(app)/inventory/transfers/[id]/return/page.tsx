import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ActionForm, Field, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatUnitCost } from "@/lib/currency";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { returnableLines } from "@/lib/inventory/transfers";
import { hasWarehouseAccess, requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

import { createReturnTransferAction } from "../../actions";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inventory.transfers"))("returnTitle") };
}

/** Send goods of an inter-unit purchase back to the unit that sold them. */
export default async function ReturnTransferPage({ params }: Props) {
  const session = await requirePermission("inventory.transfer.manage");
  const [{ id }, t, tStatus, locale] = await Promise.all([params, getTranslations("inventory.transfers"), getTranslations("status"), getLocale()]);
  if (!isUuid(id)) notFound();

  const transfer = await getDb().stockTransfer.findUnique({
    where: { id },
    select: {
      id: true, transferNumber: true, kind: true, status: true, returnOfId: true, toWarehouseId: true,
      fromBusinessUnit: { select: { code: true, name: true } }, toWarehouse: { select: { name: true } },
    },
  });
  if (!transfer || !hasWarehouseAccess(session.user, transfer.toWarehouseId)) notFound();
  const allowed = transfer.kind === "INTER_UNIT" && !transfer.returnOfId && (transfer.status === "RECEIVED" || transfer.status === "PARTIALLY_RECEIVED");
  const lines = allowed ? (await returnableLines(id)).filter((l) => l.returnable.gt(0)) : [];
  const conditions = (["AVAILABLE", "DAMAGED", "QUARANTINE"] as const).map((value) => ({ value, label: tStatus(value) }));

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={t("returnTitle")}
        description={t("returnDescription", { number: transfer.transferNumber, unit: transfer.fromBusinessUnit.name })}
        back={{ href: `/inventory/transfers/${id}`, label: transfer.transferNumber }}
      />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("returnLinesTitle")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t("returnHint", { unit: transfer.fromBusinessUnit.code })}</p>
        </CardHeader>
        <CardContent>
          {lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("returnNothing")}</p>
          ) : (
            <ActionForm action={createReturnTransferAction} hidden={{ id }} submitLabel={t("returnSubmit")} cancelHref={`/inventory/transfers/${id}`}>
              <ul className="space-y-3">
                {lines.map((line) => (
                  <li key={line.lineId} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_8rem_10rem] sm:items-end">
                    <div className="min-w-0 text-sm">
                      <p className="truncate">
                        <span className="font-mono font-medium">{line.sku.code}</span> <span className="text-muted-foreground">{line.sku.name}</span>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t("returnable", { qty: formatQuantity(line.returnable.toString(), locale), received: formatQuantity(line.received.toString(), locale) })}
                        {line.unitPrice ? ` · ${t("returnPrice", { price: formatUnitCost(line.unitPrice) })}` : ""}
                      </p>
                    </div>
                    <Field name={`qty_${line.lineId}`} label={t("returnQty")} inputMode="decimal" defaultValue="" className="text-right" />
                    <FieldSelect name={`cond_${line.lineId}`} label={t("returnCondition")} defaultValue="AVAILABLE" options={conditions} />
                  </li>
                ))}
              </ul>
              <FieldTextarea name="notes" label={t("notes")} rows={2} />
            </ActionForm>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
