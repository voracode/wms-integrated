"use client";

import { CheckCircle2, Loader2, ScanLine, Trash2, Volume2, VolumeX } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

import { beep, useErrorText } from "../../_components/use-error-text";
import { addToManifestAction, removeFromManifestAction } from "../actions";

export interface ManifestParcel {
  shipmentId: string;
  awb: string;
  shipmentNumber: string;
  orderNumber: string;
  destination: string;
  parcels: number;
}

type Feedback = { tone: "success" | "error"; text: string } | null;

/**
 * Open manifest: scan each parcel's AWB onto it. The scan box stays focused (a scanner types the code and presses
 * Enter, which is handled here and never submits a page); the server refuses a parcel of another courier or warehouse,
 * one that is already on a manifest and one that has no label.
 */
export function ManifestScan({ manifestId, parcels }: { manifestId: string; parcels: ManifestParcel[] }) {
  const t = useTranslations("outbound.manifests.scan");
  const errorText = useErrorText();
  const router = useRouter();
  const scanRef = useRef<HTMLInputElement>(null);
  const [busy, startTransition] = useTransition();
  const [code, setCode] = useState("");
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [sound, setSound] = useState(true);

  useEffect(() => {
    if (!busy) scanRef.current?.focus();
  }, [busy]);

  const say = (tone: "success" | "error", text: string) => {
    setFeedback({ tone, text });
    if (sound) beep(tone === "success");
  };

  const onScan = (event: FormEvent) => {
    event.preventDefault();
    const awb = code.trim();
    if (!awb || busy) return;
    startTransition(async () => {
      const result = await addToManifestAction({ manifestId, awb });
      setCode("");
      if (result.ok) {
        say("success", t("added", { shipment: result.data.shipmentNumber }));
        router.refresh();
      } else {
        say("error", errorText(result.error, result.params));
      }
    });
  };

  const remove = (shipmentId: string) => {
    startTransition(async () => {
      const result = await removeFromManifestAction(manifestId, shipmentId);
      if (!result.ok) say("error", errorText(result.error, result.params));
      router.refresh();
    });
  };

  return (
    <div className="space-y-5">
      <section aria-labelledby="manifest-scan-title" className="rounded-xl border bg-card p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="manifest-scan-title" className="flex items-center gap-2 text-base font-semibold">
            <ScanLine className="size-4 text-brand-teal" aria-hidden />
            {t("title")}
          </h2>
          <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => setSound((s) => !s)} aria-pressed={sound} aria-label={sound ? t("soundOff") : t("soundOn")}>
            {sound ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
          </Button>
        </div>
        <form onSubmit={onScan} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="manifest-awb">{t("label")}</Label>
            <Input id="manifest-awb" ref={scanRef} value={code} onChange={(event) => setCode(event.target.value)} placeholder={t("placeholder")} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="h-14 font-mono text-lg" />
          </div>
          <Button type="submit" size="lg" className="h-14" disabled={busy || !code.trim()}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {t("add")}
          </Button>
        </form>
        <div aria-live="polite" className="min-h-6 pt-3">
          {feedback && (
            <p className={cn("flex items-center gap-2 text-base font-medium", feedback.tone === "success" ? "text-success" : "text-destructive")} role={feedback.tone === "error" ? "alert" : undefined}>
              {feedback.tone === "success" && <CheckCircle2 className="size-5 shrink-0" aria-hidden />}
              {feedback.text}
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="manifest-parcels-title" className="overflow-hidden rounded-xl border bg-card">
        <h2 id="manifest-parcels-title" className="border-b px-4 py-3 text-base font-semibold sm:px-5">
          {t("parcelsTitle", { count: parcels.length })}
        </h2>
        {parcels.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">{t("none")}</p>
        ) : (
          <ul className="divide-y">
            {parcels.map((parcel) => (
              <li key={parcel.shipmentId} className="flex items-center gap-3 py-1 pr-2 pl-4 sm:pl-5">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-sm font-semibold">{parcel.awb}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {parcel.orderNumber} · {parcel.destination} · {t("parcelCount", { count: parcel.parcels })}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  className="size-11 text-muted-foreground hover:text-destructive"
                  disabled={busy}
                  onClick={() => remove(parcel.shipmentId)}
                  aria-label={`${t("remove")} ${parcel.awb}`}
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
