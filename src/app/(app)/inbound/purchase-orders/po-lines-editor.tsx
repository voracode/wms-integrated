"use client";

import { Plus, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState } from "react";

import { useFormState } from "@/components/forms/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatUSD } from "@/lib/currency";
import { MAX_PO_LINES } from "@/lib/inbound/po-limits";
import { cn } from "@/lib/utils";

import { searchSkusForPoAction, type SkuSuggestion } from "./actions";

interface Row {
  key: number;
  skuId: string;
  label: string;
  query: string;
  qty: string;
  cost: string;
}

const emptyRow = (key: number): Row => ({ key, skuId: "", label: "", query: "", qty: "", cost: "" });

/**
 * Editable PO lines. Each row picks a SKU with a type-ahead search (which prices it
 * from the chosen supplier's contract when there is one), then a quantity and cost.
 * Rows post as line_skuId_i / line_qty_i / line_cost_i; see parseIndexedLines().
 */
export function PoLinesEditor() {
  const t = useTranslations("inbound.po");
  const { state } = useFormState();
  const locale = useLocale();
  const [rows, setRows] = useState<Row[]>([emptyRow(0)]);
  const [nextKey, setNextKey] = useState(1);
  const [open, setOpen] = useState<{ key: number; items: SkuSuggestion[] } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(0);

  const patch = (key: number, change: Partial<Row>) => setRows((current) => current.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const search = (key: number, text: string) => {
    patch(key, { query: text, skuId: "", label: "" });
    clearTimeout(timer.current);
    if (text.trim().length < 2) return setOpen(null);
    const ticket = ++latest.current;
    timer.current = setTimeout(async () => {
      const supplierId = document.querySelector<HTMLSelectElement>('select[name="supplierId"]')?.value ?? "";
      const items = await searchSkusForPoAction(text, supplierId);
      // A slow answer to an earlier keystroke must not overwrite the answer to a later one.
      if (ticket === latest.current) setOpen({ key, items });
    }, 250);
  };

  const choose = (key: number, item: SkuSuggestion) => {
    patch(key, { skuId: item.id, label: `${item.code} — ${item.name}`, query: `${item.code} — ${item.name}`, cost: item.unitCost.replace(/\.?0+$/, "") || "0", qty: rows.find((r) => r.key === key)?.qty || "1" });
    setOpen(null);
  };

  const total = rows.reduce((sum, r) => sum + (Number(r.qty) || 0) * (Number(r.cost) || 0), 0);
  const error = state.fieldErrors?.lines;

  return (
    <div className="space-y-3">
      <div className="hidden grid-cols-[minmax(0,1fr)_7rem_8rem_2.5rem] gap-3 px-1 text-xs font-medium text-muted-foreground sm:grid">
        <span>{t("lineSku")}</span>
        <span className="text-right">{t("lineQty")}</span>
        <span className="text-right">{t("lineCost")}</span>
        <span />
      </div>

      {rows.map((row, index) => (
        <div key={row.key} className="relative grid gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_8rem_2.5rem] sm:gap-3">
          <input type="hidden" name={`line_skuId_${index}`} value={row.skuId} />
          <div className="relative">
            <Input
              value={row.query}
              onChange={(event) => search(row.key, event.target.value)}
              onBlur={() => setTimeout(() => setOpen((o) => (o?.key === row.key ? null : o)), 150)}
              placeholder={t("linePlaceholder")}
              aria-label={`${t("lineSku")} ${index + 1}`}
              autoComplete="off"
              aria-invalid={!!error && !row.skuId}
              className={cn(row.skuId && "border-success/50")}
            />
            {open?.key === row.key && (
              <ul role="listbox" className="absolute top-full right-0 left-0 z-40 mt-1 max-h-64 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg">
                {open.items.length === 0 ? (
                  <li className="px-3 py-2 text-sm text-muted-foreground">{t("noSkuFound")}</li>
                ) : (
                  open.items.map((item) => (
                    <li
                      key={item.id}
                      role="option"
                      aria-selected={false}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        choose(row.key, item);
                      }}
                      className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-1.5 text-sm hover:bg-accent"
                    >
                      <span className="min-w-0 truncate">
                        <span className="font-mono font-medium">{item.code}</span> <span className="text-muted-foreground">{item.name}</span>
                      </span>
                      <span className="tabular shrink-0 text-xs text-muted-foreground">{item.unitCost}</span>
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>
          <Input
            name={`line_qty_${index}`}
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={row.qty}
            onChange={(event) => patch(row.key, { qty: event.target.value })}
            aria-label={`${t("lineQty")} ${index + 1}`}
            className="text-right"
          />
          <Input
            name={`line_cost_${index}`}
            type="number"
            inputMode="decimal"
            min={0}
            step="0.0001"
            value={row.cost}
            onChange={(event) => patch(row.key, { cost: event.target.value })}
            aria-label={`${t("lineCost")} ${index + 1}`}
            className="text-right"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setRows((current) => (current.length > 1 ? current.filter((r) => r.key !== row.key) : [emptyRow(row.key)]))}
            aria-label={`${t("removeLine")} ${index + 1}`}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      ))}

      {error && (
        <p role="alert" className="text-xs font-medium text-destructive">
          {t("linesError")}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={rows.length >= MAX_PO_LINES}
          onClick={() => {
            setRows((current) => [...current, emptyRow(nextKey)]);
            setNextKey((n) => n + 1);
          }}
        >
          <Plus aria-hidden />
          {t("addLine")}
        </Button>
        <p className="text-sm">
          <span className="text-muted-foreground">{t("total")}: </span>
          <span className="tabular text-lg font-semibold" lang={locale}>
            {formatUSD(total)}
          </span>
        </p>
      </div>
    </div>
  );
}
