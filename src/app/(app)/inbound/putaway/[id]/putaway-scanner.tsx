"use client";

import { CheckCircle2, Loader2, MapPin, ScanLine } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

import { completePutawayAction, type PutawayDone } from "../actions";

interface Props {
  taskId: string;
  skuCode: string;
  suggestedBin: string | null;
  /** Translated "why this bin" line (empty when there is no suggestion). */
  reasonText: string;
}

/**
 * Two-scan confirmation: first the item (proves it is the right goods), then the bin.
 * Scanning a bin other than the suggested one is allowed — the server still enforces
 * zone, temperature, size and capacity — and is reported as an override.
 */
export function PutawayScanner({ taskId, skuCode, suggestedBin, reasonText }: Props) {
  const t = useTranslations("inbound.putaway");
  const tErrors = useTranslations("errors");
  const itemRef = useRef<HTMLInputElement>(null);
  const binRef = useRef<HTMLInputElement>(null);

  const [busy, startTransition] = useTransition();
  const [item, setItem] = useState("");
  const [itemOk, setItemOk] = useState(false);
  const [bin, setBin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<PutawayDone | null>(null);

  // Keep the right box ready; the bin box is disabled while a request runs, so refocus when it ends.
  useEffect(() => {
    if (done || busy) return;
    (itemOk ? binRef : itemRef).current?.focus();
  }, [itemOk, done, busy]);

  const errorText = (key: string, params: Record<string, string | number>) =>
    tErrors.has(key as never) ? (tErrors as unknown as (k: string, v?: object) => string)(key, params) : tErrors("generic");

  const onItem = (event: FormEvent) => {
    event.preventDefault();
    if (!item.trim()) return;
    setError(null);
    setItemOk(true);
  };

  const onBin = (event: FormEvent) => {
    event.preventDefault();
    if (!bin.trim() || busy) return;
    setError(null);
    startTransition(async () => {
      const result = await completePutawayAction({ taskId, binCode: bin.trim(), itemCode: item.trim() });
      if (result.ok) {
        setDone(result.data);
        return;
      }
      setError(errorText(result.error, result.params));
      // A wrong item sends the operator back to rescan it; a wrong bin only needs another bin scan.
      if (result.error === "itemMismatch") {
        setItem("");
        setItemOk(false);
      }
      setBin("");
    });
  };

  if (done) {
    return (
      <div role="status" className="space-y-4 rounded-xl border border-success/30 bg-success/10 p-6 text-center">
        <CheckCircle2 className="mx-auto size-10 text-success" aria-hidden />
        <div className="space-y-1">
          <p className="text-lg font-semibold">{t("done", { bin: done.binCode })}</p>
          {done.overridden && <p className="text-sm text-muted-foreground">{t("doneOverridden")}</p>}
          {done.grnCompleted && <p className="text-sm font-medium text-success">{t("grnCompleted")}</p>}
        </div>
        <Button asChild>
          <Link href="/inbound/putaway">{t("nextTask")}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="rounded-xl border-2 border-brand-teal/50 bg-brand-teal/5 p-5 text-center">
        <p className="flex items-center justify-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          <MapPin className="size-3.5" aria-hidden />
          {t("goTo")}
        </p>
        <p className="mt-1 font-mono text-3xl font-bold tracking-tight">{suggestedBin ?? t("reasons.no_location")}</p>
        {reasonText && <p className="mt-1 text-sm text-muted-foreground">{reasonText}</p>}
      </div>

      <form onSubmit={onItem} className="space-y-1.5">
        <Label htmlFor="put-item" className="gap-2">
          <span className={cn("inline-flex size-5 items-center justify-center rounded-full text-xs font-semibold", itemOk ? "bg-success text-white" : "bg-muted")}>{itemOk ? "✓" : "1"}</span>
          {t("scanItem", { sku: skuCode })}
        </Label>
        <div className="flex gap-2">
          <Input id="put-item" ref={itemRef} value={item} onChange={(e) => setItem(e.target.value)} disabled={itemOk} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="h-12 font-mono text-base" />
          {!itemOk && (
            <Button type="submit" size="lg" className="h-12" disabled={!item.trim()}>
              <ScanLine aria-hidden />
              <span className="sr-only">{t("confirm")}</span>
            </Button>
          )}
        </div>
      </form>

      <form onSubmit={onBin} className="space-y-1.5">
        <Label htmlFor="put-bin" className="gap-2">
          <span className="inline-flex size-5 items-center justify-center rounded-full bg-muted text-xs font-semibold">2</span>
          {t("scanBin")}
        </Label>
        <div className="flex gap-2">
          <Input id="put-bin" ref={binRef} value={bin} onChange={(e) => setBin(e.target.value)} disabled={!itemOk || busy} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="h-12 font-mono text-base" />
          <Button type="submit" size="lg" className="h-12" disabled={!itemOk || busy || !bin.trim()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <ScanLine aria-hidden />}
            <span className="sr-only">{t("confirm")}</span>
          </Button>
        </div>
      </form>

      <div aria-live="assertive" className="min-h-6">
        {error && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
