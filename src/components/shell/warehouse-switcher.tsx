"use client";

import { Check, ChevronsUpDown, Warehouse } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTransition } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { setWarehouseAction } from "@/lib/actions/preferences";

export interface WarehouseOption {
  id: string;
  code: string;
  name: string;
}

const ALL = "ALL";

/**
 * Switches the warehouse every screen is scoped to. The server re-validates the
 * choice against the user's assignments; an "All warehouses" entry appears only
 * for users who may see more than one.
 */
export function WarehouseSwitcher({ warehouses, selected }: { warehouses: WarehouseOption[]; selected: string }) {
  const t = useTranslations("topbar");
  const [pending, startTransition] = useTransition();

  if (warehouses.length === 0) {
    return (
      <span className="inline-flex h-9 items-center gap-2 rounded-lg border border-dashed px-3 text-sm text-muted-foreground">
        <Warehouse className="size-4" aria-hidden />
        {t("noWarehouse")}
      </span>
    );
  }

  const current = warehouses.find((w) => w.id === selected);
  const label = selected === ALL ? t("allWarehouses") : (current?.name ?? t("warehouse"));
  const switchable = warehouses.length > 1;

  const choose = (value: string) => startTransition(async () => void (await setWarehouseAction(value)));

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={!switchable || pending}>
        <Button
          variant="outline"
          className="h-9 max-w-[7.5rem] justify-between gap-1.5 px-2.5 font-medium sm:max-w-[15rem] sm:gap-2 sm:px-3"
          aria-label={`${t("warehouse")}: ${label}`}
        >
          <Warehouse className="size-4 shrink-0 text-brand-teal" aria-hidden />
          <span className="truncate">{label}</span>
          {current && <span className="hidden font-mono text-xs text-muted-foreground xl:inline">{current.code}</span>}
          {switchable && <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" aria-hidden />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-64">
        <DropdownMenuLabel>{t("switchWarehouse")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {warehouses.map((warehouse) => (
          <DropdownMenuItem key={warehouse.id} onSelect={() => choose(warehouse.id)}>
            <span className="w-10 font-mono text-xs text-muted-foreground">{warehouse.code}</span>
            <span className="flex-1">{warehouse.name}</span>
            {warehouse.id === selected && <Check className="size-4 text-primary" aria-hidden />}
          </DropdownMenuItem>
        ))}
        {warehouses.length > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => choose(ALL)}>
              <span className="w-10" />
              <span className="flex-1">{t("allWarehouses")}</span>
              {selected === ALL && <Check className="size-4 text-primary" aria-hidden />}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
