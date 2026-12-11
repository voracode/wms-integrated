"use client";

import { CheckCircle2, Loader2, ScanLine, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

import { removeReceiptSerialAction, scanReceiveAction, setReceiptLineQtyAction } from "../actions";

export interface WorkspaceLine {
  id: string;
  skuCode: string;
  skuName: string;
  tracking: "NONE" | "BATCH" | "SERIAL";
  batchNo: string | null;
  expiry: string | null;
  qty: number;
  serials: { id: string; serialNo: string }[];
}

export interface ExpectedRow {
  skuCode: string;
  skuName: string;
  open: number;
  counted: number;
}

interface Props {
  grnId: string;
  lines: WorkspaceLine[];
  expected: ExpectedRow[];
  locale: string;
}

type Feedback = { tone: "success" | "error"; text: string } | null;
type Pending =
  | { kind: "batch"; code: string; multiplier: number; skuLabel: string; hasExpiry: boolean }
  | { kind: "serial"; code: string; skuLabel: string }
  | null;

interface BatchDraft {
  batchNo: string;
  expiryDate: string;
  manufactureDate: string;
  supplierLot: string;
}
const emptyBatch: BatchDraft = { batchNo: "", expiryDate: "", manufactureDate: "", supplierLot: "" };

/** One short beep; `ok` is a higher, shorter tone than a rejection. Silent where audio is unavailable. */
function beep(ok: boolean) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = ok ? 880 : 220;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.08 : 0.25));
    osc.onended = () => void ctx.close();
  } catch {
    // Audio is a nicety; never let it break a scan.
  }
}

/**
 * Receiving dock screen. Barcode scanners type the code and press Enter, so the scan
 * box is a plain form that stays focused. Batch- and serial-tracked SKUs ask for the
 * extra details inline, then carry on. Every count is saved as it is made; the page is
 * refreshed from the server after each change so what you see is what is stored.
 */
export function ReceivingWorkspace({ grnId, lines, expected, locale }: Props) {
  const t = useTranslations("inbound.receiving");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const scanRef = useRef<HTMLInputElement>(null);
  const batchRef = useRef<HTMLInputElement>(null);
  const serialRef = useRef<HTMLInputElement>(null);

  const [busy, startTransition] = useTransition();
  const [code, setCode] = useState("");
  const [multiplier, setMultiplier] = useState("1");
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [batch, setBatch] = useState<BatchDraft>(emptyBatch);
  const [serial, setSerial] = useState("");
  const [sound, setSound] = useState(true);
  const [edits, setEdits] = useState<Record<string, string>>({});

  const fmt = (value: number) => formatQuantity(value, locale);

  // Keep the scan box ready: after a scan, and when a prompt closes.
  useEffect(() => {
    if (!pending && !busy) scanRef.current?.focus();
  }, [pending, busy]);
  useEffect(() => {
    if (pending?.kind === "batch") batchRef.current?.focus();
    if (pending?.kind === "serial") serialRef.current?.focus();
  }, [pending]);

  const errorText = (key: string, params: Record<string, string | number>) =>
    tErrors.has(key as never) ? (tErrors as unknown as (k: string, v?: object) => string)(key, params) : tErrors("generic");

  const say = (tone: "success" | "error", text: string) => {
    setFeedback({ tone, text });
    if (sound) beep(tone === "success");
  };

  const send = (input: { code: string; multiplier: number; serialNo?: string; batch?: BatchDraft }) => {
    startTransition(async () => {
      const result = await scanReceiveAction({ grnId, ...input, batch: input.batch });
      if (!result.ok) {
        say("error", errorText(result.error, result.params));
        // A barcode scanner types: a rejected code left in the box would be glued to the next scan.
        if (input.serialNo === undefined) setCode("");
        return;
      }
      const outcome = result.data;
      if (outcome.status === "over_receipt" || outcome.status === "unknown_code" || outcome.status === "sku_inactive" || outcome.status === "not_on_po") {
        setCode("");
      }
      switch (outcome.status) {
        case "ok":
          say("success", t("scan.added", { qty: fmt(outcome.added), sku: outcome.sku.code, total: fmt(outcome.lineQty) }));
          setCode("");
          setMultiplier("1");
          setBatch(emptyBatch);
          if (input.serialNo !== undefined) {
            setSerial("");
            serialRef.current?.focus();
          } else {
            setPending(null);
          }
          router.refresh();
          return;
        case "needs_batch":
          setFeedback(null);
          setPending({ kind: "batch", code: input.code, multiplier: input.multiplier, skuLabel: `${outcome.sku.code} — ${outcome.sku.name}`, hasExpiry: outcome.sku.hasExpiry });
          return;
        case "needs_serial":
          setFeedback(null);
          setPending({ kind: "serial", code: input.code, skuLabel: `${outcome.sku.code} — ${outcome.sku.name}` });
          return;
        case "over_receipt":
          say("error", t("scan.over_receipt", { sku: outcome.sku.code, max: fmt(outcome.max) }));
          return;
        case "unknown_code":
          say("error", t("scan.unknown_code", { code: input.code }));
          return;
        case "sku_inactive":
        case "not_on_po":
          say("error", t(`scan.${outcome.status}`, { sku: outcome.sku.code }));
          return;
      }
    });
  };

  const onScan = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed || busy) return;
    const qty = Number(multiplier.replace(",", "."));
    if (!Number.isFinite(qty) || qty <= 0) return say("error", errorText("invalidQuantity", {}));
    send({ code: trimmed, multiplier: qty });
  };

  const onBatch = (event: FormEvent) => {
    event.preventDefault();
    if (pending?.kind !== "batch" || busy) return;
    send({ code: pending.code, multiplier: pending.multiplier, batch });
  };

  const onSerial = (event: FormEvent) => {
    event.preventDefault();
    if (pending?.kind !== "serial" || busy || !serial.trim()) return;
    send({ code: pending.code, multiplier: 1, serialNo: serial.trim() });
  };

  const saveQty = (line: WorkspaceLine) => {
    const raw = edits[line.id];
    if (raw === undefined) return;
    const value = Number(raw.replace(",", "."));
    setEdits(({ [line.id]: _discarded, ...rest }) => rest);
    if (!Number.isFinite(value) || value < 0) return say("error", errorText("invalidQuantity", {}));
    if (value === line.qty) return;
    startTransition(async () => {
      const result = await setReceiptLineQtyAction(grnId, line.id, value);
      if (!result.ok) say("error", errorText(result.error, result.params));
      router.refresh();
    });
  };

  const removeSerial = (serialId: string) => {
    startTransition(async () => {
      const result = await removeReceiptSerialAction(grnId, serialId);
      if (!result.ok) say("error", errorText(result.error, result.params));
      router.refresh();
    });
  };

  return (
    <div className="space-y-6">
      <section aria-labelledby="scan-title" className="rounded-xl border bg-card p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="scan-title" className="flex items-center gap-2 text-base font-semibold">
            <ScanLine className="size-4 text-brand-teal" aria-hidden />
            {t("scanTitle")}
          </h2>
          <Button type="button" variant="ghost" size="sm" onClick={() => setSound((s) => !s)} aria-pressed={sound} aria-label={sound ? t("soundOff") : t("soundOn")}>
            {sound ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
          </Button>
        </div>

        <form onSubmit={onScan} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="scan-code">{t("scanLabel")}</Label>
            <Input
              id="scan-code"
              ref={scanRef}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder={t("scanPlaceholder")}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              inputMode="text"
              disabled={pending !== null}
              className="h-12 font-mono text-base"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="scan-qty">{t("qtyLabel")}</Label>
            <Input
              id="scan-qty"
              value={multiplier}
              onChange={(event) => setMultiplier(event.target.value)}
              inputMode="decimal"
              autoComplete="off"
              disabled={pending !== null}
              className="h-12 text-right text-base"
            />
          </div>
          <Button type="submit" size="lg" disabled={busy || pending !== null || !code.trim()} className="h-12">
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {t("add")}
          </Button>
        </form>

        <div aria-live="polite" className="min-h-6 pt-3">
          {feedback && (
            <p className={cn("flex items-center gap-2 text-sm font-medium", feedback.tone === "success" ? "text-success" : "text-destructive")} role={feedback.tone === "error" ? "alert" : undefined}>
              {feedback.tone === "success" && <CheckCircle2 className="size-4 shrink-0" aria-hidden />}
              {feedback.text}
            </p>
          )}
        </div>

        {pending?.kind === "batch" && (
          <form onSubmit={onBatch} className="mt-2 space-y-3 rounded-lg border border-brand-teal/40 bg-brand-teal/5 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">{t("batchTitle")}</h3>
                <p className="text-xs text-muted-foreground">{pending.skuLabel}</p>
              </div>
              <Button type="button" variant="ghost" size="icon" onClick={() => setPending(null)} aria-label={t("cancelPrompt")}>
                <X aria-hidden />
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="batch-no">{t("batchNo")}</Label>
                <Input id="batch-no" ref={batchRef} value={batch.batchNo} onChange={(e) => setBatch({ ...batch, batchNo: e.target.value })} autoComplete="off" className="font-mono" required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="batch-lot">{t("supplierLot")}</Label>
                <Input id="batch-lot" value={batch.supplierLot} onChange={(e) => setBatch({ ...batch, supplierLot: e.target.value })} autoComplete="off" className="font-mono" />
              </div>
              {pending.hasExpiry && (
                <div className="space-y-1.5">
                  <Label htmlFor="batch-expiry">{t("expiry")}</Label>
                  <Input id="batch-expiry" type="date" value={batch.expiryDate} onChange={(e) => setBatch({ ...batch, expiryDate: e.target.value })} required />
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="batch-mfg">{t("manufactured")}</Label>
                <Input id="batch-mfg" type="date" value={batch.manufactureDate} onChange={(e) => setBatch({ ...batch, manufactureDate: e.target.value })} />
              </div>
            </div>
            <div className="flex gap-2">
              <Button type="submit" disabled={busy || !batch.batchNo.trim()}>
                {busy && <Loader2 className="animate-spin" aria-hidden />}
                {t("confirmBatch")}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setPending(null)}>
                {t("cancelPrompt")}
              </Button>
            </div>
          </form>
        )}

        {pending?.kind === "serial" && (
          <form onSubmit={onSerial} className="mt-2 space-y-3 rounded-lg border border-brand-teal/40 bg-brand-teal/5 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">{t("serialTitle")}</h3>
                <p className="text-xs text-muted-foreground">{pending.skuLabel}</p>
              </div>
              <Button type="button" variant="ghost" size="icon" onClick={() => setPending(null)} aria-label={t("cancelPrompt")}>
                <X aria-hidden />
              </Button>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="serial-no">{t("serialLabel")}</Label>
              <Input id="serial-no" ref={serialRef} value={serial} onChange={(e) => setSerial(e.target.value)} autoComplete="off" spellCheck={false} className="h-12 font-mono text-base" />
              <p className="text-xs text-muted-foreground">{t("serialHint")}</p>
            </div>
            <div className="flex gap-2">
              <Button type="submit" disabled={busy || !serial.trim()}>
                {busy && <Loader2 className="animate-spin" aria-hidden />}
                {t("add")}
              </Button>
              <Button type="button" variant="outline" onClick={() => setPending(null)}>
                {t("doneSerials")}
              </Button>
            </div>
          </form>
        )}
      </section>

      <section aria-labelledby="counted-title" className="overflow-hidden rounded-xl border bg-card">
        <h2 id="counted-title" className="border-b px-4 py-3 text-base font-semibold sm:px-5">
          {t("counted")}
        </h2>
        {lines.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">{t("nothingCounted")}</p>
        ) : (
          <ul className="divide-y">
            {lines.map((line) => (
              <li key={line.id} className="space-y-2 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">
                      <span className="font-mono font-medium">{line.skuCode}</span> <span className="text-muted-foreground">{line.skuName}</span>
                    </p>
                    {line.batchNo && (
                      <p className="text-xs text-muted-foreground">
                        {t("batchNo")}: <span className="font-mono">{line.batchNo}</span>
                        {line.expiry && ` · ${t("expiry")}: ${line.expiry}`}
                      </p>
                    )}
                  </div>
                  {line.tracking === "SERIAL" ? (
                    <span className="tabular text-sm font-semibold">{fmt(line.qty)}</span>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <Input
                        value={edits[line.id] ?? String(line.qty)}
                        onChange={(event) => setEdits((current) => ({ ...current, [line.id]: event.target.value }))}
                        onBlur={() => saveQty(line)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            event.currentTarget.blur();
                          }
                        }}
                        inputMode="decimal"
                        aria-label={`${t("qtyLabel")} ${line.skuCode}`}
                        className="h-10 w-24 text-right"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={busy}
                        onClick={() => {
                          startTransition(async () => {
                            const result = await setReceiptLineQtyAction(grnId, line.id, 0);
                            if (!result.ok) say("error", errorText(result.error, result.params));
                            router.refresh();
                          });
                        }}
                        aria-label={`${t("removeLine")} ${line.skuCode}`}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                  )}
                </div>
                {line.tracking === "SERIAL" && line.serials.length > 0 && (
                  <ul className="flex flex-wrap gap-1.5">
                    {line.serials.map((s) => (
                      <li key={s.id} className="inline-flex items-center gap-1 rounded-md border bg-muted/40 py-0.5 pr-0.5 pl-2 font-mono text-xs">
                        {s.serialNo}
                        <button
                          type="button"
                          onClick={() => removeSerial(s.id)}
                          disabled={busy}
                          aria-label={`${t("removeSerial")} ${s.serialNo}`}
                          className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <X className="size-3.5" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="expected-title" className="overflow-hidden rounded-xl border bg-card">
        <h2 id="expected-title" className="border-b px-4 py-3 text-base font-semibold sm:px-5">
          {t("expectedTitle")}
        </h2>
        <ul className="divide-y">
          {expected.map((row) => {
            const done = row.open > 0 && row.counted >= row.open;
            const over = row.counted > row.open;
            return (
              <li key={row.skuCode} className="flex items-center gap-3 px-4 py-2.5 text-sm sm:px-5">
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-mono font-medium">{row.skuCode}</span> <span className="text-muted-foreground">{row.skuName}</span>
                </span>
                <span className={cn("tabular shrink-0 text-xs", over ? "font-medium text-warning" : done ? "font-medium text-success" : "text-muted-foreground")}>
                  {fmt(row.counted)} / {fmt(row.open)}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
