"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { cn } from "@/lib/utils";

import { PriorityBadge } from "../_components/priority-badge";
import { SlaIndicator } from "../_components/sla-indicator";

export interface WavableOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  priority: string;
  status: string;
  slaDueAt: Date;
  /** Reserved units that no pick task covers yet. */
  units: string;
}

/**
 * The waiting orders whose reservations are not in any pick task yet, most urgent first. Ticked orders travel with the
 * form as `orderIds`; with nothing ticked the service takes the most urgent orders up to the strategy's limit.
 */
export function WaveOrderPicker({ orders, now, atRiskMinutes }: { orders: WavableOrder[]; now: Date; atRiskMinutes: number }) {
  const t = useTranslations("outbound.picking");
  const [chosen, setChosen] = useState<Set<string>>(new Set());

  const toggle = (id: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (orders.length === 0) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t("noWavable")}</p>;

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t("chooseOrders")}</legend>
      <p className="text-xs text-muted-foreground">{t("chooseOrdersHint")}</p>
      <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border">
        {orders.map((order) => {
          const checked = chosen.has(order.id);
          return (
            <li key={order.id}>
              <label className={cn("flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 hover:bg-muted/50", checked && "bg-accent/40")}>
                <input
                  type="checkbox"
                  name="orderIds"
                  value={order.id}
                  checked={checked}
                  onChange={() => toggle(order.id)}
                  className="size-[18px] cursor-pointer accent-[var(--primary)]"
                />
                <span className="font-mono text-sm font-medium">{order.orderNumber}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{order.customerName}</span>
                <PriorityBadge priority={order.priority} />
                <SlaIndicator dueAt={order.slaDueAt} now={now} atRiskMinutes={atRiskMinutes} status={order.status} shippedAt={null} />
                <span className="tabular w-16 text-right text-xs text-muted-foreground">{t("unitsShort", { units: order.units })}</span>
              </label>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {t("selectedCount", { count: chosen.size })}
      </p>
    </fieldset>
  );
}
