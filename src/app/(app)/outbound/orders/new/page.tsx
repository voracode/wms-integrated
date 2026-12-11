import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { ActionForm, Field, FieldCheckbox, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { EnterAdvances } from "@/components/forms/enter-advances";
import { FormSection } from "@/components/forms/form-section";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getDb } from "@/lib/db";
import { MAX_ORDER_LINES } from "@/lib/outbound/orders";
import { requirePermission } from "@/lib/rbac/guards";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { createOrderAction } from "../actions";
import { OrderLinesEditor } from "../order-lines-editor";

const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("outbound.order"))("new") };
}

export default async function NewOrderPage() {
  await requirePermission("outbound.manage");
  const [t, f, tPriority, scope] = await Promise.all([
    getTranslations("outbound.order"),
    getTranslations("fields"),
    getTranslations("priority"),
    getWarehouseScope(),
  ]);

  // An order ships from ONE warehouse: the one selected in the top bar.
  if (!scope.current) {
    return (
      <div className="mx-auto max-w-xl space-y-4 pt-8 text-center">
        <p className="text-muted-foreground">{t("selectWarehouse")}</p>
        <Button asChild variant="outline">
          <Link href="/outbound/orders">{t("queueTitle")}</Link>
        </Button>
      </div>
    );
  }

  const db = getDb();
  const [channels, couriers] = await Promise.all([
    // Only the channels of the warehouse's unit: an order may not mix units.
    db.salesChannel.findMany({ where: { isActive: true, businessUnitId: scope.current.businessUnitId }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true, slaHours: true, type: true } }),
    db.courier.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true } }),
  ]);
  // A manual order is normally entered on the manual channel; keep it as the default when there is one.
  const defaultChannel = channels.find((c) => c.type === "MANUAL")?.id ?? channels[0]?.id ?? "";

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription", { warehouse: scope.current.name })} back={{ href: "/outbound/orders", label: t("queueTitle") }} />
      <ActionForm action={createOrderAction} hidden={{ warehouseId: scope.current.id }} cancelHref="/outbound/orders" submitLabel={t("create")}><EnterAdvances>
        <FormSection title={t("sections.order")}>
          <FieldSelect
            name="salesChannelId"
            label={t("channel")}
            required
            defaultValue={defaultChannel}
            options={channels.map((c) => ({ value: c.id, label: `${c.name} · ${t("slaHours", { hours: c.slaHours })}` }))}
            emptyLabel={t("chooseChannel")}
          />
          <Field name="externalOrderId" label={t("externalOrderId")} hint={t("externalOrderIdHint")} autoComplete="off" className="font-mono" maxLength={100} />
          <FieldSelect name="priority" label={t("priority")} required defaultValue="NORMAL" options={PRIORITIES.map((p) => ({ value: p, label: tPriority(p) }))} />
          <FieldSelect
            name="preferredCourierId"
            label={t("preferredCourier")}
            options={couriers.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }))}
            emptyLabel={t("noPreference")}
          />
          <Field name="shippingFee" label={t("shippingFee")} hint={t("shippingFeeHint")} inputMode="decimal" className="text-right" />
        </FormSection>

        <FormSection title={t("sections.customer")}>
          <Field name="customerName" label={t("customerName")} required autoComplete="off" maxLength={120} />
          <Field name="customerEmail" type="email" label={f("email")} autoComplete="off" />
          <Field name="customerPhone" label={f("phone")} autoComplete="off" maxLength={40} />
        </FormSection>

        <FormSection title={t("sections.shipTo")} description={t("shipToHint")}>
          <Field name="shipToName" label={t("shipToName")} required autoComplete="off" maxLength={120} />
          <Field name="shipToPhone" label={f("phone")} autoComplete="off" maxLength={40} />
          <Field name="shipToLine1" label={f("address")} required autoComplete="off" maxLength={200} className="sm:col-span-2" />
          <Field name="shipToLine2" label={f("address2")} autoComplete="off" maxLength={200} className="sm:col-span-2" />
          <Field name="shipToCity" label={f("city")} autoComplete="off" maxLength={80} />
          <Field name="shipToMunicipality" label={f("municipality")} autoComplete="off" maxLength={80} />
          <Field name="shipToPostalCode" label={f("postalCode")} autoComplete="off" maxLength={20} />
          <Field name="shipToCountry" label={f("country")} hint={f("countryHint")} defaultValue="TL" required maxLength={2} autoComplete="off" className="font-mono uppercase" />
        </FormSection>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("sections.lines")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("linesHint")}</p>
          </CardHeader>
          <CardContent>
            <OrderLinesEditor warehouseId={scope.current.id} maxLines={MAX_ORDER_LINES} />
          </CardContent>
        </Card>

        <FormSection title={t("sections.finish")} columns={1}>
          <FieldTextarea name="notes" label={f("notes")} rows={2} />
          <FieldCheckbox name="allocate" label={t("reserveNow")} hint={t("reserveNowHint")} defaultChecked />
        </FormSection>
      </EnterAdvances></ActionForm>
    </div>
  );
}
