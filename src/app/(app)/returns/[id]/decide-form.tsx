"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { ActionForm, FieldTextarea, useFormState } from "@/components/forms/action-form";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

import { decideRmaAction } from "../actions";
import { EnterAdvances } from "../enter-advances";
import { FieldError, useHasFieldError } from "../field-error";

export interface DecideLine {
  id: string;
  skuCode: string;
  skuName: string;
  /** Serial-numbered unit (always exactly one). */
  serialNo: string | null;
  received: number;
  /** What the inspector recommended; "PENDING" when nothing was recorded. */
  disposition: "PENDING" | "RESTOCK" | "RETURN_TO_SUPPLIER" | "WRITE_OFF";
  notes: string | null;
  inspectorName: string | null;
  /** Supplier the inspection named; without one nothing can go back to a supplier. */
  supplierName: string | null;
}

interface Split {
  restock: string;
  toSupplier: string;
  writeOff: string;
  bin: string;
}

type Outcome = "restock" | "toSupplier" | "writeOff";

/** What the manager typed, as a non-negative number (anything unreadable counts as 0). */
const clean = (raw: string): number => {
  const n = Number(raw.trim().replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const round = (value: number): number => Math.round(value * 1000) / 1000;

/** The recommended split: the whole received quantity under the inspector's disposition. */
function prefill(line: DecideLine): Split {
  const all = String(line.received);
  const split: Split = { restock: "0", toSupplier: "0", writeOff: "0", bin: "" };
  if (line.disposition === "RESTOCK") split.restock = all;
  else if (line.disposition === "RETURN_TO_SUPPLIER" && line.supplierName) split.toSupplier = all;
  else if (line.disposition === "WRITE_OFF") split.writeOff = all;
  return split;
}

function outcomeOf(split: Split): Outcome | "" {
  if (clean(split.restock) > 0) return "restock";
  if (clean(split.toSupplier) > 0) return "toSupplier";
  if (clean(split.writeOff) > 0) return "writeOff";
  return "";
}

function QuantityInput({ lineId, name, label, value, onChange }: { lineId: string; name: Outcome; label: string; value: string; onChange: (value: string) => void }) {
  const baseId = useId();
  const invalid = useHasFieldError(`${name}_${lineId}`);
  return (
    <div className="space-y-1.5">
      <label htmlFor={baseId} className="text-sm leading-none font-medium">
        {label}
      </label>
      <Input id={baseId} name={`${name}_${lineId}`} value={value} onChange={(event) => onChange(event.target.value)} inputMode="decimal" placeholder="0" autoComplete="off" aria-invalid={invalid} className="text-right" />
      <FieldError name={`${name}_${lineId}`} />
    </div>
  );
}

function Row({ line, split, onChange, locale }: { line: DecideLine; split: Split; onChange: (next: Split) => void; locale: string }) {
  const t = useTranslations("returns");
  const tStatus = useTranslations("status");
  const baseId = useId();
  const binError = useHasFieldError(`bin_${line.id}`);
  const fmt = (value: number) => formatQuantity(value, locale);

  const restock = clean(split.restock);
  const assigned = round(restock + clean(split.toSupplier) + clean(split.writeOff));
  const balanced = assigned === round(line.received);
  const serial = line.serialNo !== null;
  const chosen = outcomeOf(split);

  // A serial-numbered unit is one unit with one outcome: a select replaces the three quantities.
  const choose = (outcome: string) =>
    onChange({ ...split, restock: outcome === "restock" ? "1" : "0", toSupplier: outcome === "toSupplier" ? "1" : "0", writeOff: outcome === "writeOff" ? "1" : "0" });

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
          <span className="tabular font-semibold">{fmt(line.received)}</span>
        </p>
      </div>

      <p className="text-xs text-muted-foreground">
        {line.disposition === "PENDING" ? t("decide.notInspected") : t("decide.recommended", { disposition: tStatus(line.disposition) })}
        {line.disposition === "RETURN_TO_SUPPLIER" && (line.supplierName ? ` · ${t("columns.supplier")}: ${line.supplierName}` : ` · ${t("decide.noSupplier")}`)}
        {line.inspectorName && ` · ${t("decide.inspectedBy", { name: line.inspectorName })}`}
        {line.notes && ` · “${line.notes}”`}
      </p>

      {serial ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <input type="hidden" name={`restock_${line.id}`} value={split.restock} />
          <input type="hidden" name={`toSupplier_${line.id}`} value={split.toSupplier} />
          <input type="hidden" name={`writeOff_${line.id}`} value={split.writeOff} />
          <div className="space-y-1.5">
            <label htmlFor={`${baseId}-outcome`} className="text-sm leading-none font-medium">
              {t("decide.outcome")}
            </label>
            <NativeSelect id={`${baseId}-outcome`} value={chosen} onChange={(event) => choose(event.target.value)}>
              <option value="">{t("decide.chooseOutcome")}</option>
              <option value="restock">{t("decide.restock")}</option>
              {line.supplierName && <option value="toSupplier">{t("decide.toSupplier")}</option>}
              <option value="writeOff">{t("decide.writeOff")}</option>
            </NativeSelect>
          </div>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-3">
          <QuantityInput lineId={line.id} name="restock" label={t("decide.restock")} value={split.restock} onChange={(value) => onChange({ ...split, restock: value })} />
          {line.supplierName ? (
            <QuantityInput lineId={line.id} name="toSupplier" label={t("decide.toSupplier")} value={split.toSupplier} onChange={(value) => onChange({ ...split, toSupplier: value })} />
          ) : (
            <input type="hidden" name={`toSupplier_${line.id}`} value="0" />
          )}
          <QuantityInput lineId={line.id} name="writeOff" label={t("decide.writeOff")} value={split.writeOff} onChange={(value) => onChange({ ...split, writeOff: value })} />
        </div>
      )}

      {restock > 0 && (
        <div className="max-w-sm space-y-1.5">
          <label htmlFor={`${baseId}-bin`} className="text-sm leading-none font-medium">
            {t("decide.bin")}
            <span className="ml-1 text-destructive" aria-hidden>
              *
            </span>
          </label>
          <Input
            id={`${baseId}-bin`}
            name={`bin_${line.id}`}
            value={split.bin}
            onChange={(event) => onChange({ ...split, bin: event.target.value })}
            autoComplete="off"
            spellCheck={false}
            maxLength={80}
            aria-invalid={binError}
            aria-describedby={`${baseId}-bin-hint`}
            className="font-mono"
          />
          <p id={`${baseId}-bin-hint`} className="text-xs text-muted-foreground">
            {t("decide.binHint")}
          </p>
          <FieldError name={`bin_${line.id}`} />
        </div>
      )}

      <p aria-live="polite" className={cn("tabular text-xs font-medium", balanced ? "text-success" : "text-destructive")}>
        {balanced ? t("decide.balanced", { total: fmt(line.received) }) : t("decide.unbalanced", { assigned: fmt(assigned), total: fmt(line.received) })}
      </p>
    </li>
  );
}

function Lines({ lines, locale }: { lines: DecideLine[]; locale: string }) {
  const t = useTranslations("returns");
  const { state } = useFormState();
  const [splits, setSplits] = useState<Record<string, Split>>(() =>
    Object.fromEntries(
      lines.map((line) => {
        const typed = state.values;
        const start = prefill(line);
        return [
          line.id,
          {
            restock: typed?.[`restock_${line.id}`] ?? start.restock,
            toSupplier: typed?.[`toSupplier_${line.id}`] ?? start.toSupplier,
            writeOff: typed?.[`writeOff_${line.id}`] ?? start.writeOff,
            bin: typed?.[`bin_${line.id}`] ?? start.bin,
          },
        ];
      }),
    ),
  );

  const empty: Split = { restock: "0", toSupplier: "0", writeOff: "0", bin: "" };
  const total = (pick: (split: Split) => string) => round(lines.reduce((sum, line) => sum + clean(pick(splits[line.id] ?? empty)), 0));
  const restock = total((s) => s.restock);
  const toSupplier = total((s) => s.toSupplier);
  const writeOff = total((s) => s.writeOff);
  const fmt = (value: number) => formatQuantity(value, locale);

  return (
    <div className="space-y-4">
      <ul className="space-y-4">
        {lines.map((line) => (
          <Row key={line.id} line={line} split={splits[line.id] ?? empty} locale={locale} onChange={(next) => setSplits((current) => ({ ...current, [line.id]: next }))} />
        ))}
      </ul>

      <section aria-live="polite" aria-label={t("decide.previewTitle")} className="space-y-2 rounded-xl border bg-muted/30 p-4 text-sm">
        <h3 className="font-medium">{t("decide.previewTitle")}</h3>
        {restock + toSupplier + writeOff === 0 ? (
          <p className="text-muted-foreground">{t("decide.previewEmpty")}</p>
        ) : (
          <ul className="space-y-1.5 text-muted-foreground">
            {restock > 0 && <li>{t("decide.preview.restock", { qty: fmt(restock) })}</li>}
            {toSupplier > 0 && <li>{t("decide.preview.toSupplier", { qty: fmt(toSupplier) })}</li>}
            {writeOff > 0 && <li>{t("decide.preview.writeOff", { qty: fmt(writeOff) })}</li>}
          </ul>
        )}
      </section>
    </div>
  );
}

export function DecideForm({ rmaId, lines, locale }: { rmaId: string; lines: DecideLine[]; locale: string }) {
  const t = useTranslations("returns");
  return (
    <ActionForm action={decideRmaAction} hidden={{ id: rmaId }} submitLabel={t("decide.submit")}>
      <EnterAdvances className="space-y-6">
        <Lines lines={lines} locale={locale} />
        <FieldTextarea name="notes" label={t("decide.notes")} hint={t("decide.notesHint")} rows={2} />
      </EnterAdvances>
    </ActionForm>
  );
}
