"use client";

import { useTranslations } from "next-intl";

import { ActionForm, Field } from "@/components/forms/action-form";
import { formatQuantity } from "@/lib/format";

import { receiveRmaAction } from "../actions";
import { EnterAdvances } from "../enter-advances";

export interface ReceiveLine {
  id: string;
  skuCode: string;
  skuName: string;
  /** Serial-numbered unit: the operator scans its serial number instead of typing a quantity. */
  serial: boolean;
  batchNo: string | null;
  /** Units still expected on this line. */
  remaining: number;
}

export function ReceiveForm({ rmaId, lines, locale }: { rmaId: string; lines: ReceiveLine[]; locale: string }) {
  const t = useTranslations("returns");
  const fmt = (value: number) => formatQuantity(value, locale);

  return (
    <ActionForm action={receiveRmaAction} hidden={{ id: rmaId }} submitLabel={t("receive.submit")}>
      <EnterAdvances>
        <ul className="space-y-4">
          {lines.map((line) => (
            <li key={line.id} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_16rem] sm:items-end">
              <div className="min-w-0 text-sm">
                <p className="truncate">
                  <span className="font-mono font-medium">{line.skuCode}</span> <span className="text-muted-foreground">{line.skuName}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("receive.remaining", { qty: fmt(line.remaining) })}
                  {line.batchNo && ` · ${t("columns.batch")}: ${line.batchNo}`}
                </p>
              </div>
              {line.serial ? (
                <Field name={`serial_${line.id}`} label={t("receive.serial")} hint={t("receive.serialHint")} autoComplete="off" spellCheck={false} maxLength={80} />
              ) : (
                <Field name={`qty_${line.id}`} label={t("receive.qty")} inputMode="decimal" defaultValue={String(line.remaining)} autoComplete="off" />
              )}
            </li>
          ))}
        </ul>
      </EnterAdvances>
    </ActionForm>
  );
}
