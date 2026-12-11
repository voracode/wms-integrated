"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { ActionForm, Field, FieldSelect, useFormState } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

import { createRmaAction } from "../actions";
import { EnterAdvances } from "../enter-advances";
import { FieldError, useHasFieldError } from "../field-error";

export interface ReturnFormLine {
  id: string;
  skuCode: string;
  skuName: string;
  serial: boolean;
  shipped: number;
  committed: number;
  returnable: number;
  /** Shipped serial numbers no active return covers yet. */
  serials: string[];
}

export interface ReturnFormProps {
  orderId: string;
  lines: ReturnFormLine[];
  reasons: { value: string; label: string }[];
  customer: { name: string; email: string; phone: string };
  locale: string;
}

/** A quantity as the person typed it (anything unreadable counts as 0). */
const clean = (raw: string): number => {
  const n = Number(raw.trim().replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Serial numbers typed one per line, or separated by commas or semicolons. */
const countSerials = (text: string): number => text.split(/[\r\n,;]+/).filter((s) => s.trim() !== "").length;

const HINT_SERIALS = 10;

function LineRow({ line, locale, qty, serials, onQty, onSerials }: {
  line: ReturnFormLine;
  locale: string;
  qty: string;
  serials: string;
  onQty: (value: string) => void;
  onSerials: (value: string) => void;
}) {
  const t = useTranslations("returns");
  const baseId = useId();
  const qtyError = useHasFieldError(`qty_${line.id}`);
  const serialError = useHasFieldError(`serials_${line.id}`);
  const fmt = (value: number) => formatQuantity(value, locale);

  const wanted = clean(qty);
  const typed = countSerials(serials);
  const open = line.returnable > 0;
  const tooMany = wanted > line.returnable;
  const serialMismatch = line.serial && wanted > 0 && typed > 0 && typed !== wanted;

  return (
    <li className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="min-w-0 text-sm">
          <span className="font-mono font-medium">{line.skuCode}</span> <span className="text-muted-foreground">{line.skuName}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          {t("new.shipped", { qty: fmt(line.shipped) })}
          {line.committed > 0 && ` · ${t("new.inReturns", { qty: fmt(line.committed) })}`}
          {" · "}
          <span className={cn("font-semibold", open ? "text-foreground" : "text-muted-foreground")}>{t("new.canReturn", { qty: fmt(line.returnable) })}</span>
        </p>
      </div>

      {open ? (
        <div className={cn("grid gap-3", line.serial && "lg:grid-cols-[10rem_minmax(0,1fr)]")}>
          <div className="space-y-1.5">
            <label htmlFor={`${baseId}-qty`} className="text-sm leading-none font-medium">
              {t("new.qty")}
            </label>
            <Input
              id={`${baseId}-qty`}
              name={`qty_${line.id}`}
              value={qty}
              onChange={(event) => onQty(event.target.value)}
              inputMode={line.serial ? "numeric" : "decimal"}
              placeholder="0"
              autoComplete="off"
              aria-invalid={qtyError || tooMany}
              aria-describedby={tooMany ? `${baseId}-over` : undefined}
              className="text-right"
            />
            <FieldError name={`qty_${line.id}`} />
            {tooMany && (
              <p id={`${baseId}-over`} role="alert" className="text-xs font-medium text-destructive">
                {t("new.tooMany", { max: fmt(line.returnable) })}
              </p>
            )}
          </div>

          {line.serial && (
            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-serials`} className="text-sm leading-none font-medium">
                {t("new.serials")}
              </label>
              <Textarea
                id={`${baseId}-serials`}
                name={`serials_${line.id}`}
                value={serials}
                onChange={(event) => onSerials(event.target.value)}
                rows={3}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={serialError || serialMismatch}
                aria-describedby={`${baseId}-serials-hint`}
                className="font-mono"
              />
              <p id={`${baseId}-serials-hint`} className="text-xs text-muted-foreground">
                {t("new.serialsHint")}
              </p>
              <p aria-live="polite" className={cn("tabular text-xs font-medium", serialMismatch ? "text-destructive" : "text-muted-foreground")}>
                {t("new.serialCount", { typed, wanted: Math.floor(wanted) })}
              </p>
              <FieldError name={`serials_${line.id}`} />
              {line.serials.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t("new.serialChoices", { count: line.serials.length })} <span className="font-mono">{line.serials.slice(0, HINT_SERIALS).join(", ")}</span>
                  {line.serials.length > HINT_SERIALS && ` +${line.serials.length - HINT_SERIALS}`}
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("new.nothingLeft")}</p>
      )}
    </li>
  );
}

function Lines({ lines, locale }: { lines: ReturnFormLine[]; locale: string }) {
  const { state } = useFormState();
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, state.values?.[`qty_${l.id}`] ?? ""])));
  const [serials, setSerials] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, state.values?.[`serials_${l.id}`] ?? ""])));

  return (
    <ul className="space-y-4">
      {lines.map((line) => (
        <LineRow
          key={line.id}
          line={line}
          locale={locale}
          qty={qty[line.id] ?? ""}
          serials={serials[line.id] ?? ""}
          onQty={(value) => setQty((current) => ({ ...current, [line.id]: value }))}
          onSerials={(value) => setSerials((current) => ({ ...current, [line.id]: value }))}
        />
      ))}
    </ul>
  );
}

export function ReturnForm({ orderId, lines, reasons, customer, locale }: ReturnFormProps) {
  const t = useTranslations("returns");
  return (
    <ActionForm action={createRmaAction} hidden={{ salesOrderId: orderId }} cancelHref="/returns" submitLabel={t("new.submit")}>
      <EnterAdvances className="space-y-6">
        <FormSection title={t("new.sections.return")}>
          <FieldSelect name="reason" label={t("reason")} required options={reasons} emptyLabel={t("new.chooseReason")} />
          <Field name="externalRef" label={t("facts.externalRef")} hint={t("new.externalRefHint")} maxLength={80} autoComplete="off" />
        </FormSection>

        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b py-4">
            <CardTitle className="text-base">{t("new.sections.lines")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("new.linesHint")}</p>
          </CardHeader>
          <CardContent className="space-y-4 p-4">
            <Lines lines={lines} locale={locale} />
          </CardContent>
        </Card>

        <FormSection title={t("new.sections.customer")} description={t("new.customerHint")} columns={3}>
          <Field name="customerName" label={t("facts.customerName")} defaultValue={customer.name} maxLength={160} autoComplete="off" />
          <Field name="customerEmail" label={t("facts.customerEmail")} type="email" defaultValue={customer.email} maxLength={160} autoComplete="off" />
          <Field name="customerPhone" label={t("facts.customerPhone")} type="tel" defaultValue={customer.phone} maxLength={40} autoComplete="off" />
        </FormSection>
      </EnterAdvances>
    </ActionForm>
  );
}
