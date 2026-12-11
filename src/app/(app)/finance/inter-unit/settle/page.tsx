import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { ActionForm, Field, FieldSelect, FieldTextarea } from "@/components/forms/action-form";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { formatUSD } from "@/lib/currency";
import { toDiliDateKey } from "@/lib/datetime";
import { getDb } from "@/lib/db";
import { settlementLimit } from "@/lib/finance/intercompany";
import { requirePermission } from "@/lib/rbac/guards";
import { getAccessibleUnits } from "@/lib/unit-context";
import { isUuid } from "@/lib/validation";

import { recordSettlementAction } from "../../actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("finance.interUnit"))("settleTitle") };
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Record a payment between two units, or set their mutual debts off (super admin only). */
export default async function SettlePage({ searchParams }: Props) {
  await requirePermission("finance.manage");
  const [raw, t] = await Promise.all([searchParams, getTranslations("finance.interUnit")]);
  const db = getDb();
  // Only the units this admin may book into.
  const units = (await getAccessibleUnits()).map((u) => ({ id: u.id, code: u.code, name: u.name })).sort((a, b) => a.code.localeCompare(b.code));
  const ids = new Set(units.map((u) => u.id));
  const payer = isUuid(one(raw.payer)) && ids.has(one(raw.payer)) ? one(raw.payer) : "";
  const payee = isUuid(one(raw.payee)) && ids.has(one(raw.payee)) && one(raw.payee) !== payer ? one(raw.payee) : "";
  const limits =
    payer && payee
      ? { payment: await settlementLimit(db, "PAYMENT", payer, payee), netting: await settlementLimit(db, "NETTING", payer, payee) }
      : null;
  const options = units.map((u) => ({ value: u.id, label: `${u.code} · ${u.name}` }));
  const code = (id: string) => units.find((u) => u.id === id)?.code ?? "";

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title={t("settleTitle")} description={t("settleDescription")} back={{ href: "/finance/inter-unit", label: t("title") }} />
      {limits && (
        <dl className="grid gap-3 rounded-xl border bg-card p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">{t("maxPayment", { payer: code(payer), payee: code(payee) })}</dt>
            <dd className="tabular mt-0.5 font-medium">{formatUSD(limits.payment.toNumber())}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("maxNetting")}</dt>
            <dd className="tabular mt-0.5 font-medium">{formatUSD(limits.netting.toNumber())}</dd>
          </div>
        </dl>
      )}
      <Card>
        <CardContent>
          <ActionForm action={recordSettlementAction} submitLabel={t("settleSubmit")} cancelHref="/finance/inter-unit">
            <FieldSelect
              name="kind"
              label={t("kind")}
              defaultValue="PAYMENT"
              options={[
                { value: "PAYMENT", label: t("kinds.PAYMENT") },
                { value: "NETTING", label: t("kinds.NETTING") },
              ]}
              hint={t("kindHint")}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldSelect name="payerUnitId" label={t("payer")} defaultValue={payer} options={options} emptyLabel="—" required />
              <FieldSelect name="payeeUnitId" label={t("payee")} defaultValue={payee} options={options} emptyLabel="—" required />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                name="amount"
                label={t("amount")}
                inputMode="decimal"
                required
                className="text-right"
                defaultValue={limits && limits.payment.gt(0) ? limits.payment.toFixed(2) : ""}
              />
              <Field name="settledOn" label={t("settledOn")} type="date" required defaultValue={toDiliDateKey(new Date())} />
            </div>
            <Field name="reference" label={t("reference")} hint={t("referenceHint")} maxLength={120} />
            <FieldTextarea name="notes" label={t("notes")} rows={2} />
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}
