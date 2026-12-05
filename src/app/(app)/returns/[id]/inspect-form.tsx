"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { ActionForm, useFormState } from "@/components/forms/action-form";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { formatQuantity } from "@/lib/format";

import { inspectRmaAction } from "../actions";
import { EnterAdvances } from "../enter-advances";
import { FieldError, useHasFieldError } from "../field-error";

export type InspectDisposition = "RESTOCK" | "RETURN_TO_SUPPLIER" | "WRITE_OFF";
const DISPOSITIONS: InspectDisposition[] = ["RESTOCK", "RETURN_TO_SUPPLIER", "WRITE_OFF"];

export interface InspectLine {
  id: string;
  skuCode: string;
  skuName: string;
  serialNo: string | null;
  received: number;
  /** What an earlier inspection recorded, or "" when the line has not been inspected yet. */
  disposition: InspectDisposition | "";
  notes: string;
  supplierId: string;
}

export interface SupplierOption {
  id: string;
  label: string;
}

function Row({ line, suppliers, locale }: { line: InspectLine; suppliers: SupplierOption[]; locale: string }) {
  const t = useTranslations("returns");
  const tStatus = useTranslations("status");
  const { state } = useFormState();
  const baseId = useId();
  const [disposition, setDisposition] = useState<string>(state.values?.[`disposition_${line.id}`] ?? line.disposition);
  const dispositionError = useHasFieldError(`disposition_${line.id}`);
  const supplierError = useHasFieldError(`supplier_${line.id}`);
  const notesError = useHasFieldError(`notes_${line.id}`);

  return (
    <li className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="min-w-0 text-sm">
          <span className="font-mono font-medium">{line.skuCode}</span> <span className="text-muted-foreground">{line.skuName}</span>
          {line.serialNo && (
            <span className="ml-2 text-xs text-muted-foreground">
              {t("columns.serial")}: <span className="font-mono">{line.serialNo}</span>
            </span>
          )}
        </p>
        <p className="text-sm">
          <span className="text-muted-foreground">{t("inspect.received")}: </span>
          <span className="tabular font-semibold">{formatQuantity(line.received, locale)}</span>
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor={`${baseId}-disposition`} className="text-sm leading-none font-medium">
            {t("inspect.disposition")}
          </label>
          <NativeSelect
            id={`${baseId}-disposition`}
            name={`disposition_${line.id}`}
            value={disposition}
            onChange={(event) => setDisposition(event.target.value)}
            aria-invalid={dispositionError}
          >
            <option value="">{t("inspect.notYet")}</option>
            {DISPOSITIONS.map((value) => (
              <option key={value} value={value}>
                {tStatus(value)}
              </option>
            ))}
          </NativeSelect>
          <FieldError name={`disposition_${line.id}`} />
        </div>

        {disposition === "RETURN_TO_SUPPLIER" && (
          <div className="space-y-1.5">
            <label htmlFor={`${baseId}-supplier`} className="text-sm leading-none font-medium">
              {t("inspect.supplier")}
            </label>
            <NativeSelect id={`${baseId}-supplier`} name={`supplier_${line.id}`} defaultValue={state.values?.[`supplier_${line.id}`] ?? line.supplierId} aria-invalid={supplierError}>
              <option value="">{t("inspect.chooseSupplier")}</option>
              {suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.label}
                </option>
              ))}
            </NativeSelect>
            {suppliers.length === 0 && <p className="text-xs text-muted-foreground">{t("inspect.noSuppliers")}</p>}
            <FieldError name={`supplier_${line.id}`} />
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${baseId}-notes`} className="text-sm leading-none font-medium">
          {t("inspect.notes")}
        </label>
        <Textarea id={`${baseId}-notes`} name={`notes_${line.id}`} rows={2} maxLength={500} defaultValue={state.values?.[`notes_${line.id}`] ?? line.notes} aria-invalid={notesError} />
        <FieldError name={`notes_${line.id}`} />
      </div>
    </li>
  );
}

export function InspectForm({ rmaId, lines, suppliers, locale }: { rmaId: string; lines: InspectLine[]; suppliers: SupplierOption[]; locale: string }) {
  const t = useTranslations("returns");
  return (
    <ActionForm action={inspectRmaAction} hidden={{ id: rmaId }} submitLabel={t("inspect.submit")}>
      <EnterAdvances>
        <ul className="space-y-4">
          {lines.map((line) => (
            <Row key={line.id} line={line} suppliers={suppliers} locale={locale} />
          ))}
        </ul>
      </EnterAdvances>
    </ActionForm>
  );
}
