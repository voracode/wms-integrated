"use client";

import { Plus, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState } from "react";

import { useFormState } from "@/components/forms/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatUSD } from "@/lib/currency";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

import { searchSkusForOrderAction, type OrderSkuSuggestion } from "./actions";

interface Row {
  key: number;
  skuId: string;
  query: string;
  qty: string;
  price: string;
  available: string | null;
}

const emptyRow = (key: number): Row => ({ key, skuId: "", query: "", qty: "", price: "", available: null });

/**
 * Rows of (SKU, quantity, unit price) for a manual order. The SKU box is a type-ahead that shows the list price and
 * what is sellable in the order's warehouse; the price is pre-filled from the list price and can be overridden.
 * Rows post as line_skuId_i / line_qty_i / line_price_i; line_pending_i flags text that was never chosen from the list.
 */
export function OrderLinesEditor({ warehouseId, maxLines }: { warehouseId: string; maxLines: number }) {
  const t = useTranslations("outbound.order");
  const locale = useLocale();
  const { state } = useFormState();
  const [rows, setRows] = useState<Row[]>([emptyRow(0)]);
  const [nextKey, setNextKey] = useState(1);
  const [open, setOpen] = useState<{ key: number; items: OrderSkuSuggestion[] } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(0);

  const patch = (key: number, change: Partial<Row>) => setRows((current) => current.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const search = (key: number, text: string) => {
    patch(key, { query: text, skuId: "", available: null });
    clearTimeout(timer.current);
    // Every keystroke invalidates the searches still in flight, short text included.
    const ticket = ++latest.current;
    if (text.trim().length < 2) return setOpen(null);
    timer.current = setTimeout(async () => {
      try {
        const items = await searchSkusForOrderAction(text, warehouseId);
        if (ticket === latest.current) setOpen({ key, items });
      } catch {
        // An expired session or a dropped connection: no suggestions; the form's own submit reports the problem.
        if (ticket === latest.current) setOpen(null);
      }
    }, 250);
  };

  const choose = (key: number, item: OrderSkuSuggestion) => {
    patch(key, {
      skuId: item.id,
      query: `${item.code} — ${item.name}`,
      available: item.available,
      price: item.listPrice,
      qty: rows.find((r) => r.key === key)?.qty || "1",
    });
    setOpen(null);
  };

  const total = rows.reduce((sum, row) => {
    const qty = Number(row.qty.replace(",", "."));
    const price = Number(row.price.replace(",", "."));
    return row.skuId && Number.isFinite(qty) && Number.isFinite(price) ? sum + qty * price : sum;
  }, 0);

  const error = state.fieldErrors?.lines;

  return (
    <div className="space-y-3">
      <div className="hidden gap-3 text-xs font-medium text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_6rem_7.5rem_2.5rem]" aria-hidden>
        <span>{t("lineSku")}</span>
        <span className="text-right">{t("lineQty")}</span>
        <span className="text-right">{t("linePrice")}</span>
        <span />
      </div>

      {rows.map((row, index) => (
        <div key={row.key} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_6rem_7.5rem_2.5rem] sm:gap-3">
          <input type="hidden" name={`line_skuId_${index}`} value={row.skuId} />
          <input type="hidden" name={`line_pending_${index}`} value={row.query.trim() !== "" && !row.skuId ? "1" : "0"} />
          <div className="relative">
            <Input
              value={row.query}
              onChange={(event) => search(row.key, event.target.value)}
              onBlur={() => setTimeout(() => setOpen((o) => (o?.key === row.key ? null : o)), 150)}
              onKeyDown={(event) => {
                // Enter in a search box must never submit the form (it would send a half-typed row, or none at all).
                if (event.key === "Enter") {
                  event.preventDefault();
                  const first = open?.key === row.key ? open.items[0] : undefined;
                  if (first) choose(row.key, first);
                }
              }}
              placeholder={t("linePlaceholder")}
              aria-label={`${t("lineSku")} ${index + 1}`}
              autoComplete="off"
              aria-invalid={!!error && !row.skuId}
              className={cn(row.skuId && "border-success/50")}
            />
            {row.available !== null && <p className="mt-1 text-xs text-muted-foreground">{t("availableHere", { qty: formatQuantity(row.available, locale) })}</p>}
            {open?.key === row.key && (
              <ul role="listbox" aria-label={t("lineSku")} className="absolute top-full right-0 left-0 z-40 mt-1 max-h-64 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg">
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
                      <span className="tabular shrink-0 text-right text-xs text-muted-foreground">
                        {formatUSD(item.listPrice)} · {formatQuantity(item.available, locale)}
                      </span>
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>
          <Input
            name={`line_qty_${index}`}
            inputMode="decimal"
            value={row.qty}
            onChange={(event) => patch(row.key, { qty: event.target.value })}
            aria-label={`${t("lineQty")} ${index + 1}`}
            className="text-right"
          />
          <Input
            name={`line_price_${index}`}
            inputMode="decimal"
            value={row.price}
            onChange={(event) => patch(row.key, { price: event.target.value })}
            aria-label={`${t("linePrice")} ${index + 1}`}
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={rows.length >= maxLines}
          onClick={() => {
            setRows((current) => [...current, emptyRow(nextKey)]);
            setNextKey((n) => n + 1);
          }}
        >
          <Plus aria-hidden />
          {t("addLine")}
        </Button>
        <p className="tabular text-sm font-medium">
          {t("subtotal")}: {formatUSD(total)}
        </p>
      </div>
    </div>
  );
}
