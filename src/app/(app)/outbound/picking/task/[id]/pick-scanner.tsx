"use client";

import { AlertTriangle, CheckCircle2, Loader2, ScanLine, Trash2, Volume2, VolumeX } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

import { beep, useErrorText } from "../../../_components/use-error-text";
import { confirmPickAction, type PickConfirmed } from "../../actions";

interface Props {
  taskId: string;
  binCode: string;
  binBarcode: string | null;
  skuCode: string;
  skuBarcodes: string[];
  /** Units still to pick on this task. */
  remaining: number;
  tracking: "NONE" | "BATCH" | "SERIAL";
  locale: string;
}

/** Errors after which the screen shows the server's current state instead of what it assumed. */
const REFRESH_ON = new Set(["invalidState", "taskAssignedToOther", "waveNotReleased", "notFound"]);

/**
 * The picker's handheld flow for one task: scan the shelf, scan the item, confirm the quantity (serial-numbered goods
 * also take every unit's serial number). The first two scans are checked here for instant feedback and checked again by
 * the server, which is the authority. Taking less than asked is a SHORT PICK: it needs a second, explicit confirmation
 * that spells out what it means. After a confirmed pick the next task on the route is opened automatically.
 */
export function PickScanner({ taskId, binCode, binBarcode, skuCode, skuBarcodes, remaining, tracking, locale }: Props) {
  const t = useTranslations("outbound.picking.scan");
  const errorText = useErrorText();
  const router = useRouter();
  const binRef = useRef<HTMLInputElement>(null);
  const itemRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  const serialRef = useRef<HTMLInputElement>(null);

  const [busy, startTransition] = useTransition();
  const [bin, setBin] = useState("");
  const [binOk, setBinOk] = useState(false);
  const [item, setItem] = useState("");
  const [itemOk, setItemOk] = useState(false);
  const [qtyText, setQtyText] = useState(String(remaining));
  const [serials, setSerials] = useState<string[]>([]);
  const [serialText, setSerialText] = useState("");
  const [confirmShort, setConfirmShort] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<PickConfirmed | null>(null);
  const [sound, setSound] = useState(true);

  const serial = tracking === "SERIAL";
  const fmt = (value: number) => formatQuantity(value, locale);

  const fail = (text: string) => {
    setError(text);
    if (sound) beep(false);
  };

  // Keep the right box ready.
  useEffect(() => {
    if (done || busy || confirmShort) return;
    if (!binOk) binRef.current?.focus();
    else if (!itemOk) itemRef.current?.focus();
    else if (serial) serialRef.current?.focus();
    else qtyRef.current?.focus();
  }, [binOk, itemOk, serial, done, busy, confirmShort]);

  // A full pick moves on by itself; a short pick waits so that the warning is read.
  useEffect(() => {
    if (!done || done.short > 0 || !done.nextTaskId) return;
    const timer = setTimeout(() => router.replace(`/outbound/picking/task/${done.nextTaskId}`), 1200);
    return () => clearTimeout(timer);
  }, [done, router]);

  const onBin = (event: FormEvent) => {
    event.preventDefault();
    const scanned = bin.trim();
    if (!scanned) return;
    // The same rule the server applies: the bin's barcode exactly, or its code in any letter case.
    if (scanned !== binBarcode && scanned.toUpperCase() !== binCode.toUpperCase()) {
      fail(errorText("pickWrongBin", { bin: binCode }));
      setBin("");
      return;
    }
    setError(null);
    setBinOk(true);
    if (sound) beep(true);
  };

  const onItem = (event: FormEvent) => {
    event.preventDefault();
    const scanned = item.trim();
    if (!scanned) return;
    if (!skuBarcodes.includes(scanned) && scanned.toUpperCase() !== skuCode.toUpperCase()) {
      fail(errorText("pickWrongItem", { sku: skuCode }));
      setItem("");
      return;
    }
    setError(null);
    setItemOk(true);
    if (sound) beep(true);
  };

  const quantity = (): number | null => {
    const raw = qtyText.trim().replace(",", ".");
    if (!/^\d{1,10}(\.\d{1,3})?$/.test(raw)) return null;
    return Number(raw);
  };

  const onSerial = (event: FormEvent) => {
    event.preventDefault();
    const value = serialText.trim();
    if (!value) return;
    if (serials.includes(value)) {
      fail(t("serialDuplicate", { serial: value }));
      setSerialText("");
      return;
    }
    if (serials.length >= remaining) {
      fail(t("serialLimit", { max: remaining }));
      setSerialText("");
      return;
    }
    setError(null);
    setSerials((current) => [...current, value]);
    setSerialText("");
    if (sound) beep(true);
  };

  const submit = (force: boolean) => {
    if (busy) return;
    const qty = quantity();
    if (qty === null) return fail(errorText("invalidQuantity"));
    if (qty > remaining) return fail(errorText("pickTooMany", { max: remaining }));
    if (serial) {
      if (!Number.isInteger(qty)) return fail(errorText("serialQuantityWhole"));
      if (serials.length !== qty) return fail(errorText("pickSerialCount", { count: qty }));
    }
    if (qty < remaining && !force) {
      setError(null);
      setConfirmShort(true);
      return;
    }

    setError(null);
    startTransition(async () => {
      const result = await confirmPickAction({ taskId, binCode: bin.trim(), itemCode: item.trim(), qty, serialNos: serial ? serials : undefined });
      if (result.ok) {
        if (sound) beep(true);
        setConfirmShort(false);
        setDone(result.data);
        return;
      }
      fail(errorText(result.error, result.params));
      setConfirmShort(false);
      // The server disagreed with a scan: take that step again.
      if (result.error === "pickWrongBin") {
        setBin("");
        setBinOk(false);
      } else if (result.error === "pickWrongItem") {
        setItem("");
        setItemOk(false);
      } else if (REFRESH_ON.has(result.error)) {
        router.refresh();
      }
    });
  };

  if (done) {
    return (
      <div role="status" className={cn("space-y-4 rounded-xl border p-6 text-center", done.short > 0 ? "border-warning/35 bg-warning/10" : "border-success/30 bg-success/10")}>
        {done.short > 0 ? <AlertTriangle className="mx-auto size-10 text-warning" aria-hidden /> : <CheckCircle2 className="mx-auto size-10 text-success" aria-hidden />}
        <div className="space-y-1">
          <p className="text-lg font-semibold">{done.short > 0 ? t("doneShort", { qty: fmt(done.short) }) : t("done")}</p>
          {done.short > 0 && <p className="text-sm text-muted-foreground">{t("doneShortHint")}</p>}
          {!done.nextTaskId && <p className="text-sm font-medium">{t("waveDone")}</p>}
        </div>
        {done.nextTaskId ? (
          <Button asChild size="lg" className="h-14 w-full text-base">
            <Link href={`/outbound/picking/task/${done.nextTaskId}`}>{t("nextTask")}</Link>
          </Button>
        ) : (
          <Button asChild size="lg" variant="outline" className="h-14 w-full text-base">
            <Link href="/outbound/picking">{t("backToPicking")}</Link>
          </Button>
        )}
      </div>
    );
  }

  const qty = quantity();
  const short = qty !== null && qty < remaining ? remaining - qty : 0;
  const step = (n: number, ok: boolean) => (
    <span className={cn("inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold", ok ? "bg-success text-success-foreground" : "bg-muted")}>{ok ? "✓" : n}</span>
  );

  return (
    <div className="space-y-5">
      <div className="flex justify-end">
        <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => setSound((s) => !s)} aria-pressed={sound} aria-label={sound ? t("soundOff") : t("soundOn")}>
          {sound ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
        </Button>
      </div>

      <form onSubmit={onBin} className="space-y-1.5">
        <Label htmlFor="pick-bin" className="gap-2 text-base">
          {step(1, binOk)}
          {t("scanBin", { bin: binCode })}
        </Label>
        <div className="flex gap-2">
          <Input id="pick-bin" ref={binRef} value={bin} onChange={(e) => setBin(e.target.value)} disabled={binOk || busy} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="h-14 font-mono text-lg" />
          {!binOk && (
            <Button type="submit" size="lg" className="size-14" disabled={!bin.trim()}>
              <ScanLine aria-hidden />
              <span className="sr-only">{t("confirm")}</span>
            </Button>
          )}
        </div>
      </form>

      <form onSubmit={onItem} className="space-y-1.5">
        <Label htmlFor="pick-item" className="gap-2 text-base">
          {step(2, itemOk)}
          {t("scanItem", { sku: skuCode })}
        </Label>
        <div className="flex gap-2">
          <Input id="pick-item" ref={itemRef} value={item} onChange={(e) => setItem(e.target.value)} disabled={!binOk || itemOk || busy} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="h-14 font-mono text-lg" />
          {!itemOk && (
            <Button type="submit" size="lg" className="size-14" disabled={!binOk || !item.trim()}>
              <ScanLine aria-hidden />
              <span className="sr-only">{t("confirm")}</span>
            </Button>
          )}
        </div>
      </form>

      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="pick-qty" className="gap-2 text-base">
            {step(3, false)}
            {t("quantity", { max: fmt(remaining) })}
          </Label>
          <Input
            id="pick-qty"
            ref={qtyRef}
            value={qtyText}
            onChange={(e) => {
              setQtyText(e.target.value);
              setConfirmShort(false);
            }}
            onKeyDown={(e) => {
              // Enter must never submit by accident: it only confirms the quantity field.
              if (e.key === "Enter") e.preventDefault();
            }}
            inputMode={serial ? "numeric" : "decimal"}
            disabled={!itemOk || busy}
            autoComplete="off"
            className="h-14 text-right text-2xl font-semibold"
          />
        </div>

        {serial && (
          <form onSubmit={onSerial} className="space-y-2 rounded-lg border p-3">
            <Label htmlFor="pick-serial" className="text-base">
              {t("serialLabel", { count: serials.length, total: qty !== null ? qty : remaining })}
            </Label>
            <div className="flex gap-2">
              <Input id="pick-serial" ref={serialRef} value={serialText} onChange={(e) => setSerialText(e.target.value)} disabled={!itemOk || busy} autoComplete="off" spellCheck={false} className="h-14 font-mono text-lg" />
              <Button type="submit" size="lg" variant="outline" className="h-14" disabled={!itemOk || busy || !serialText.trim()}>
                {t("addSerial")}
              </Button>
            </div>
            {serials.length > 0 && (
              <ul className="divide-y rounded-lg border">
                {serials.map((value) => (
                  <li key={value} className="flex items-center justify-between gap-2 pl-3 font-mono text-sm">
                    {value}
                    <Button type="button" variant="ghost" className="size-11 text-muted-foreground hover:text-destructive" onClick={() => setSerials((current) => current.filter((s) => s !== value))} aria-label={`${t("removeSerial")} ${value}`}>
                      <Trash2 aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </form>
        )}

        {confirmShort && short > 0 ? (
          <div role="alertdialog" aria-labelledby="short-title" aria-describedby="short-body" className="space-y-3 rounded-xl border-2 border-warning bg-warning/10 p-4">
            <p id="short-title" className="flex items-center gap-2 text-base font-semibold text-warning">
              <AlertTriangle className="size-5 shrink-0" aria-hidden />
              {t("shortTitle")}
            </p>
            <p id="short-body" className="text-sm">
              {t("shortBody", { qty: fmt(qty ?? 0), total: fmt(remaining), short: fmt(short) })}
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button type="button" variant="outline" className="h-12" onClick={() => setConfirmShort(false)} disabled={busy}>
                {t("shortBack")}
              </Button>
              <Button type="button" className="h-12 bg-warning text-warning-foreground hover:bg-warning/90" onClick={() => submit(true)} disabled={busy}>
                {busy && <Loader2 className="animate-spin" aria-hidden />}
                {t("shortConfirm")}
              </Button>
            </div>
          </div>
        ) : (
          <Button type="button" size="lg" className="h-14 w-full text-base" onClick={() => submit(false)} disabled={!itemOk || busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {short > 0 ? t("confirmShort") : t("confirmPick")}
          </Button>
        )}
      </div>

      <div aria-live="assertive" className="min-h-6">
        {error && (
          <p role="alert" className="text-base font-medium text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
