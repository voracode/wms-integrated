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

import { beep, useErrorText } from "../../_components/use-error-text";
import { removePackItemAction, scanPackAction } from "../actions";

export interface StationLine {
  id: string;
  skuCode: string;
  skuName: string;
  /** Units the order needs (ordered minus cancelled). */
  need: number;
  picked: number;
  packed: number;
}

export interface CartonItem {
  id: string;
  skuCode: string;
  skuName: string;
  qty: number;
  serialNo: string | null;
}

interface Props {
  packageId: string;
  packageNumber: string;
  lines: StationLine[];
  items: CartonItem[];
  locale: string;
}

type Feedback = { tone: "success" | "error"; text: string } | null;

/**
 * Scan station for one open carton. The scan box stays focused: a barcode scanner types the code and presses Enter, which
 * is handled here and never submits a page. Every scan is checked by the server against what was picked for the order,
 * so a wrong or surplus item is refused on the spot. Serial-numbered goods ask for the unit's serial number next.
 */
export function PackStation({ packageId, packageNumber, lines, items, locale }: Props) {
  const t = useTranslations("outbound.packing.station");
  const errorText = useErrorText();
  const router = useRouter();
  const scanRef = useRef<HTMLInputElement>(null);
  const serialRef = useRef<HTMLInputElement>(null);

  const [busy, startTransition] = useTransition();
  const [code, setCode] = useState("");
  const [qtyText, setQtyText] = useState("1");
  const [serial, setSerial] = useState("");
  const [needSerial, setNeedSerial] = useState<{ code: string; sku: string } | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [sound, setSound] = useState(true);

  const fmt = (value: number) => formatQuantity(value, locale);

  useEffect(() => {
    if (busy) return;
    (needSerial ? serialRef : scanRef).current?.focus();
  }, [busy, needSerial]);

  const say = (tone: "success" | "error", text: string) => {
    setFeedback({ tone, text });
    if (sound) beep(tone === "success");
  };

  const send = (input: { code: string; qty?: number; serialNo?: string }) => {
    startTransition(async () => {
      const result = await scanPackAction({ packageId, ...input });
      if (result.ok) {
        say("success", t("added", { qty: fmt(result.data.units), sku: result.data.sku }));
        setCode("");
        setQtyText("1");
        setSerial("");
        setNeedSerial(null);
        router.refresh();
        return;
      }
      if (result.error === "packSerialRequired") {
        // The item is right but it is serial-numbered: ask for the unit's serial number.
        setFeedback(null);
        setNeedSerial({ code: input.code, sku: String(result.params.sku ?? "") });
        return;
      }
      say("error", errorText(result.error, result.params));
      // A rejected code left in the box would be glued to the next scan.
      if (input.serialNo === undefined) setCode("");
      else setSerial("");
    });
  };

  const onScan = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed || busy) return;
    const qty = Number(qtyText.trim().replace(",", "."));
    if (!Number.isInteger(qty) || qty < 1 || qty > 10_000) return say("error", errorText("invalidQuantity"));
    send({ code: trimmed, qty });
  };

  const onSerial = (event: FormEvent) => {
    event.preventDefault();
    if (!needSerial || busy || !serial.trim()) return;
    send({ code: needSerial.code, serialNo: serial.trim() });
  };

  const remove = (itemId: string) => {
    startTransition(async () => {
      const result = await removePackItemAction(itemId);
      if (!result.ok) say("error", errorText(result.error, result.params));
      router.refresh();
    });
  };

  return (
    <div className="space-y-5">
      <section aria-labelledby="scan-title" className="rounded-xl border bg-card p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="scan-title" className="flex items-center gap-2 text-base font-semibold">
            <ScanLine className="size-4 text-brand-teal" aria-hidden />
            {t("scanTitle", { carton: packageNumber })}
          </h2>
          <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => setSound((s) => !s)} aria-pressed={sound} aria-label={sound ? t("soundOff") : t("soundOn")}>
            {sound ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
          </Button>
        </div>

        <form onSubmit={onScan} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="pack-code">{t("scanLabel")}</Label>
            <Input
              id="pack-code"
              ref={scanRef}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder={t("scanPlaceholder")}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              disabled={needSerial !== null}
              className="h-14 font-mono text-lg"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pack-qty">{t("qtyLabel")}</Label>
            <Input
              id="pack-qty"
              value={qtyText}
              onChange={(event) => setQtyText(event.target.value)}
              onKeyDown={(event) => {
                // Enter in the quantity box only moves on; it never submits by accident.
                if (event.key === "Enter") {
                  event.preventDefault();
                  scanRef.current?.focus();
                }
              }}
              inputMode="numeric"
              autoComplete="off"
              disabled={needSerial !== null}
              className="h-14 text-right text-lg"
            />
          </div>
          <Button type="submit" size="lg" disabled={busy || needSerial !== null || !code.trim()} className="h-14">
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {t("add")}
          </Button>
        </form>

        {needSerial && (
          <form onSubmit={onSerial} className="mt-4 space-y-3 rounded-lg border border-brand-teal/40 bg-brand-teal/5 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">{t("serialTitle")}</h3>
                <p className="text-xs text-muted-foreground">{t("serialHint", { sku: needSerial.sku })}</p>
              </div>
              <Button
                type="button"
                variant="ghost"
                className="size-11"
                onClick={() => {
                  setNeedSerial(null);
                  setSerial("");
                  setCode("");
                }}
                aria-label={t("cancelSerial")}
              >
                <X aria-hidden />
              </Button>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pack-serial">{t("serialLabel")}</Label>
              <Input id="pack-serial" ref={serialRef} value={serial} onChange={(e) => setSerial(e.target.value)} autoComplete="off" spellCheck={false} className="h-14 font-mono text-lg" />
            </div>
            <Button type="submit" size="lg" className="h-12" disabled={busy || !serial.trim()}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              {t("add")}
            </Button>
          </form>
        )}

        <div aria-live="polite" className="min-h-6 pt-3">
          {feedback && (
            <p className={cn("flex items-center gap-2 text-base font-medium", feedback.tone === "success" ? "text-success" : "text-destructive")} role={feedback.tone === "error" ? "alert" : undefined}>
              {feedback.tone === "success" && <CheckCircle2 className="size-5 shrink-0" aria-hidden />}
              {feedback.text}
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="progress-title" className="overflow-hidden rounded-xl border bg-card">
        <h2 id="progress-title" className="border-b px-4 py-3 text-base font-semibold sm:px-5">
          {t("progressTitle")}
        </h2>
        <ul className="divide-y">
          {lines.map((line) => {
            const complete = line.packed >= line.need;
            return (
              <li key={line.id} className="flex items-center gap-3 px-4 py-2.5 text-sm sm:px-5">
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-mono font-medium">{line.skuCode}</span> <span className="text-muted-foreground">{line.skuName}</span>
                </span>
                <span className={cn("tabular shrink-0 font-medium", complete ? "text-success" : "text-foreground")}>
                  {complete && <CheckCircle2 className="mr-1 inline size-4 align-text-bottom" aria-hidden />}
                  {t("packedOfPicked", { packed: fmt(line.packed), picked: fmt(line.picked) })}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="carton-title" className="overflow-hidden rounded-xl border bg-card">
        <h2 id="carton-title" className="border-b px-4 py-3 text-base font-semibold sm:px-5">
          {t("cartonTitle", { carton: packageNumber })}
        </h2>
        {items.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">{t("cartonEmpty")}</p>
        ) : (
          <ul className="divide-y">
            {items.map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-1 pr-2 pl-4 text-sm sm:pl-5">
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-mono font-medium">{item.skuCode}</span>
                  {item.serialNo && <span className="ml-2 font-mono text-xs text-muted-foreground">{item.serialNo}</span>}
                  <span className="ml-2 text-muted-foreground">{item.skuName}</span>
                </span>
                <span className="tabular shrink-0 font-semibold">× {fmt(item.qty)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  className="size-11 text-muted-foreground hover:text-destructive"
                  disabled={busy}
                  onClick={() => remove(item.id)}
                  aria-label={`${t("removeItem")} ${item.skuCode}${item.serialNo ? ` ${item.serialNo}` : ""}`}
                >
                  <Trash2 aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
