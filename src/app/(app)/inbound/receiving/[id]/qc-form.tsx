"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { ActionForm, useFormState } from "@/components/forms/action-form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

import { recordQcAction } from "../actions";

export interface QcLine {
  id: string;
  skuCode: string;
  skuName: string;
  tracking: "NONE" | "BATCH" | "SERIAL";
  batchNo: string | null;
  received: number;
}

/** What the inspector typed, as a non-negative number (anything unreadable counts as 0). */
const clean = (raw: string) => {
  const n = Number(raw.trim().replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

function Lines({ lines, locale }: { lines: QcLine[]; locale: string }) {
  const t = useTranslations("inbound.qc");
  const { state } = useFormState();
  const fmt = (value: number) => formatQuantity(value, locale);
  const [damaged, setDamaged] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, state.values?.[`damaged_${l.id}`] ?? ""])));
  const [quarantined, setQuarantined] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, state.values?.[`quarantined_${l.id}`] ?? ""])));

  return (
    <ul className="space-y-4">
      {lines.map((line) => {
        const d = clean(damaged[line.id] ?? "");
        const q = clean(quarantined[line.id] ?? "");
        // Display only: the server recomputes what passed with exact decimals. Rounded to the 3 stored decimals.
        const passed = Math.round((line.received - d - q) * 1000) / 1000;
        const over = passed < 0;
        const step = line.tracking === "SERIAL" ? 1 : "any";
        const fieldError = (name: string) => !!state.fieldErrors?.[`${name}_${line.id}`];

        return (
          <li key={line.id} className="space-y-3 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="min-w-0 text-sm">
                <span className="font-mono font-medium">{line.skuCode}</span> <span className="text-muted-foreground">{line.skuName}</span>
                {line.batchNo && (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {t("batch")}: <span className="font-mono">{line.batchNo}</span>
                  </span>
                )}
              </p>
              <p className="text-sm">
                <span className="text-muted-foreground">{t("received")}: </span>
                <span className="tabular font-semibold">{fmt(line.received)}</span>
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <span className="text-sm leading-none font-medium">{t("passed")}</span>
                <p className={cn("tabular flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm font-semibold", over ? "text-destructive" : "text-success")} aria-live="polite">
                  {fmt(Math.max(0, passed))}
                </p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={`damaged_${line.id}`} className="text-sm leading-none font-medium">
                  {t("damaged")}
                </label>
                <Input
                  id={`damaged_${line.id}`}
                  name={`damaged_${line.id}`}
                  value={damaged[line.id] ?? ""}
                  onChange={(event) => setDamaged((current) => ({ ...current, [line.id]: event.target.value }))}
                  inputMode={line.tracking === "SERIAL" ? "numeric" : "decimal"}
                  step={step}
                  placeholder="0"
                  autoComplete="off"
                  aria-invalid={fieldError("damaged")}
                  className="text-right"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor={`quarantined_${line.id}`} className="text-sm leading-none font-medium">
                  {t("quarantined")}
                </label>
                <Input
                  id={`quarantined_${line.id}`}
                  name={`quarantined_${line.id}`}
                  value={quarantined[line.id] ?? ""}
                  onChange={(event) => setQuarantined((current) => ({ ...current, [line.id]: event.target.value }))}
                  inputMode={line.tracking === "SERIAL" ? "numeric" : "decimal"}
                  step={step}
                  placeholder="0"
                  autoComplete="off"
                  aria-invalid={fieldError("quarantined")}
                  className="text-right"
                />
              </div>
            </div>

            {over && (
              <p role="alert" className="text-xs font-medium text-destructive">
                {t("tooMany", { received: fmt(line.received) })}
              </p>
            )}

            <div className="space-y-1.5">
              <label htmlFor={`notes_${line.id}`} className="text-sm leading-none font-medium">
                {t("notes")}
              </label>
              <Textarea id={`notes_${line.id}`} name={`notes_${line.id}`} rows={2} maxLength={500} defaultValue={state.values?.[`notes_${line.id}`] ?? ""} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function QcForm({ grnId, lines, locale }: { grnId: string; lines: QcLine[]; locale: string }) {
  const t = useTranslations("inbound.qc");
  return (
    <ActionForm action={recordQcAction} hidden={{ grnId }} submitLabel={t("submit")}>
      <Lines lines={lines} locale={locale} />
    </ActionForm>
  );
}
