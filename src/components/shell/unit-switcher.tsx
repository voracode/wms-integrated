"use client";

import { Building2, Check, ChevronsUpDown } from "lucide-react";
import Image from "next/image";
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
import { setUnitAction } from "@/lib/actions/preferences";
import { cn } from "@/lib/utils";

export interface UnitOption {
  id: string;
  code: string;
  name: string;
  logoUrl: string | null;
  accentColor: string | null;
}

const ALL = "ALL";

/** The unit's logo (the uploaded files are square, on a dark ground), or its code when it has none. */
export function UnitLogo({ unit, className }: { unit: UnitOption; className?: string }) {
  if (unit.logoUrl) {
    return <Image src={unit.logoUrl} alt="" width={24} height={24} className={cn("size-6 shrink-0 rounded-md bg-black object-contain", className)} />;
  }
  return (
    <span
      className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-md font-mono text-[0.6rem] font-semibold text-white", className)}
      style={{ backgroundColor: unit.accentColor ?? "var(--muted-foreground)" }}
      aria-hidden
    >
      {unit.code.slice(0, 3)}
    </span>
  );
}

/** Group mode: the first logos overlapping, so "the whole group" is recognisable at a glance. */
function GroupLogos({ units }: { units: UnitOption[] }) {
  return (
    <span className="flex shrink-0 -space-x-2" aria-hidden>
      {units.slice(0, 4).map((unit) => (
        <UnitLogo key={unit.id} unit={unit} className="size-5 ring-2 ring-background" />
      ))}
    </span>
  );
}

/**
 * Switches the business unit every screen is scoped to: its warehouses, SKUs, suppliers and channels. The server
 * re-validates the choice against the user's access; the "whole group" entry appears only for users who may see more
 * than one unit. A user of one unit still sees it, disabled, as the sign of whose stock they are working on.
 */
export function UnitSwitcher({ units, selected }: { units: UnitOption[]; selected: string }) {
  const t = useTranslations("units");
  const [pending, startTransition] = useTransition();

  if (units.length === 0) {
    return (
      <span className="inline-flex h-9 items-center gap-2 rounded-lg border border-dashed px-3 text-sm text-muted-foreground">
        <Building2 className="size-4" aria-hidden />
        {t("noUnit")}
      </span>
    );
  }

  const current = units.find((u) => u.id === selected);
  const group = selected === ALL;
  const label = group ? t("groupMode") : (current?.name ?? t("unit"));
  const switchable = units.length > 1;
  const choose = (value: string) => startTransition(async () => void (await setUnitAction(value)));

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={!switchable || pending}>
        <Button
          variant="outline"
          className="h-9 max-w-[8.5rem] justify-between gap-1.5 border-[color:var(--unit-accent,var(--border))] px-1.5 font-medium sm:max-w-[14rem] sm:gap-2 sm:pr-3"
          aria-label={`${t("unit")}: ${label}`}
        >
          {group ? <GroupLogos units={units} /> : current && <UnitLogo unit={current} />}
          <span className="truncate">{label}</span>
          {switchable && <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" aria-hidden />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-64">
        <DropdownMenuLabel>{t("switchUnit")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {units.map((unit) => (
          <DropdownMenuItem key={unit.id} onSelect={() => choose(unit.id)} className="gap-2.5">
            <UnitLogo unit={unit} />
            <span className="flex-1">{unit.name}</span>
            <span className="font-mono text-xs text-muted-foreground">{unit.code}</span>
            <Check className={cn("size-4 text-primary", unit.id === selected ? "opacity-100" : "opacity-0")} aria-hidden />
          </DropdownMenuItem>
        ))}
        {switchable && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => choose(ALL)} className="gap-2.5">
              <GroupLogos units={units} />
              <span className="flex flex-1 flex-col">
                <span>{t("groupMode")}</span>
                <span className="text-xs text-muted-foreground">{t("groupModeHint")}</span>
              </span>
              <Check className={cn("size-4 text-primary", group ? "opacity-100" : "opacity-0")} aria-hidden />
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
