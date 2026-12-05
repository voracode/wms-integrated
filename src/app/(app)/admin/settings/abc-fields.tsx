"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const toNumber = (text: string): number => (text.trim() === "" ? Number.NaN : Number(text.trim().replace(",", ".")));

/**
 * The two ABC limits with a live reading of what they mean ("A ≤ 80 %, B ≤ 95 %, C = the rest"). The same rule the
 * server applies (0 < A < B ≤ 100) is checked as the administrator types, so a mistake is explained before saving.
 * The server decides in the end.
 */
export function AbcFields({ defaultA, defaultB }: { defaultA: number; defaultB: number }) {
  const t = useTranslations("adminSettings");
  const base = useId();
  const [a, setA] = useState(String(defaultA));
  const [b, setB] = useState(String(defaultB));

  const na = toNumber(a);
  const nb = toNumber(b);
  const valid = Number.isFinite(na) && Number.isFinite(nb) && na > 0 && na < nb && nb <= 100;

  return (
    <div className="space-y-3">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${base}-a`}>{t("abcA")}</Label>
          <Input id={`${base}-a`} name="a" type="number" inputMode="decimal" min={0} max={100} step={0.1} value={a} onChange={(event) => setA(event.target.value)} aria-describedby={`${base}-hint`} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${base}-b`}>{t("abcB")}</Label>
          <Input id={`${base}-b`} name="b" type="number" inputMode="decimal" min={0} max={100} step={0.1} value={b} onChange={(event) => setB(event.target.value)} aria-describedby={`${base}-hint`} />
        </div>
      </div>
      <p id={`${base}-hint`} role="status" aria-live="polite" className={valid ? "text-sm font-medium tabular" : "text-sm font-medium text-destructive"}>
        {valid ? t("abcHint", { a: na, b: nb }) : t("abcInvalid")}
      </p>
    </div>
  );
}
