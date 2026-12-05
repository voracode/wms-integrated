"use client";

import { AlertTriangle, CheckCircle2, CircleDashed, Handshake, Loader2, ScanLine, Volume2, VolumeX, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

import { beep, useErrorText } from "../../_components/use-error-text";
import { handOverAction } from "../actions";
import { SignaturePad } from "./signature-pad";

export interface ExpectedParcel {
  shipmentId: string;
  awb: string;
  shipmentNumber: string;
  orderNumber: string;
  destination: string;
}

interface Props {
  manifestId: string;
  courierName: string;
  expected: ExpectedParcel[];
}

type Feedback = { tone: "success" | "warning" | "error"; text: string } | null;

/** Scanned codes compare case-insensitively and ignore surrounding whitespace, exactly as the server does. */
const normalise = (value: string): string => value.trim().toUpperCase();

/** Enter in a text box must never submit anything: a handover cannot be undone. */
const ignoreEnter = (event: KeyboardEvent<HTMLInputElement>) => {
  if (event.key === "Enter") event.preventDefault();
};

/**
 * Handover of a closed manifest. Every parcel is scanned and compared with what the manifest expects (a running list
 * shows what is scanned, what is still missing and what does not belong). Only an exact match can be handed over; the
 * server checks the same thing again. Nothing here submits on Enter: the handover needs the button and then an
 * explicit confirmation, because it books the stock out and cannot be undone.
 */
export function HandoverForm({ manifestId, courierName, expected }: Props) {
  const t = useTranslations("outbound.manifests.handover");
  const errorText = useErrorText();
  const router = useRouter();
  const scanRef = useRef<HTMLInputElement>(null);
  const [busy, startTransition] = useTransition();

  const [code, setCode] = useState("");
  const [scanned, setScanned] = useState<string[]>([]);
  const [driverName, setDriverName] = useState("");
  const [vehiclePlate, setVehiclePlate] = useState("");
  const [receivedByName, setReceivedByName] = useState("");
  const [signature, setSignature] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [sound, setSound] = useState(true);
  const [completed, setCompleted] = useState(false);

  const expectedKeys = new Map(expected.map((parcel) => [normalise(parcel.awb), parcel]));
  const missing = expected.filter((parcel) => !scanned.includes(normalise(parcel.awb)));
  const extra = scanned.filter((key) => !expectedKeys.has(key));
  const matched = expected.length - missing.length;
  const exact = missing.length === 0 && extra.length === 0;

  useEffect(() => {
    if (!busy && !completed && !confirming) scanRef.current?.focus();
  }, [busy, completed, confirming]);

  const say = (tone: "success" | "warning" | "error", text: string) => {
    setFeedback({ tone, text });
    if (sound) beep(tone === "success");
  };

  const onScan = (event: FormEvent) => {
    event.preventDefault();
    const key = normalise(code);
    setCode("");
    if (!key) return;
    if (scanned.includes(key)) return say("warning", t("alreadyScanned", { awb: key }));
    setConfirming(false);
    setScanned((current) => [...current, key]);
    if (expectedKeys.has(key)) say("success", t("scanOk", { awb: key }));
    else say("error", t("scanExtra", { awb: key }));
  };

  const unscan = (key: string) => {
    setConfirming(false);
    setScanned((current) => current.filter((value) => value !== key));
  };

  const review = () => {
    if (!driverName.trim() || !receivedByName.trim()) return say("error", errorText("handoverNamesRequired"));
    if (!exact) return say("error", t("notExact", { missing: missing.length, extra: extra.length }));
    setFeedback(null);
    setConfirming(true);
  };

  const submit = () => {
    startTransition(async () => {
      const result = await handOverAction({ manifestId, scannedAwbs: scanned, driverName, vehiclePlate, receivedByName, signatureData: signature });
      if (!result.ok) {
        setConfirming(false);
        say("error", errorText(result.error, result.params));
        return;
      }
      setCompleted(true);
      if (sound) beep(true);
      router.replace(`/outbound/manifests/${manifestId}?notice=manifestHandedOver`);
    });
  };

  if (completed) {
    return (
      <div role="status" className="space-y-3 rounded-xl border border-success/30 bg-success/10 p-6 text-center">
        <CheckCircle2 className="mx-auto size-10 text-success" aria-hidden />
        <p className="text-lg font-semibold">{t("done")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section aria-labelledby="handover-scan-title" className="rounded-xl border bg-card p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="handover-scan-title" className="flex items-center gap-2 text-base font-semibold">
            <ScanLine className="size-4 text-brand-teal" aria-hidden />
            {t("scanTitle", { courier: courierName })}
          </h2>
          <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => setSound((s) => !s)} aria-pressed={sound} aria-label={sound ? t("soundOff") : t("soundOn")}>
            {sound ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
          </Button>
        </div>
        <form onSubmit={onScan} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="handover-awb">{t("scanLabel")}</Label>
            <Input id="handover-awb" ref={scanRef} value={code} onChange={(event) => setCode(event.target.value)} placeholder={t("scanPlaceholder")} autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={busy} className="h-14 font-mono text-lg" />
          </div>
          <Button type="submit" size="lg" className="h-14" disabled={busy || !code.trim()}>
            {t("scan")}
          </Button>
        </form>
        <div aria-live="polite" className="min-h-6 pt-3">
          {feedback && (
            <p
              className={cn("flex items-center gap-2 text-base font-medium", feedback.tone === "success" ? "text-success" : feedback.tone === "warning" ? "text-warning" : "text-destructive")}
              role={feedback.tone === "error" ? "alert" : undefined}
            >
              {feedback.tone === "success" ? <CheckCircle2 className="size-5 shrink-0" aria-hidden /> : <AlertTriangle className="size-5 shrink-0" aria-hidden />}
              {feedback.text}
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="handover-check-title" className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5">
          <h2 id="handover-check-title" className="text-base font-semibold">
            {t("checkTitle")}
          </h2>
          <p className={cn("tabular text-sm font-medium", exact ? "text-success" : "text-muted-foreground")} aria-live="polite">
            {t("progress", { scanned: matched, total: expected.length, missing: missing.length, extra: extra.length })}
          </p>
        </div>
        <ul className="divide-y">
          {expected.map((parcel) => {
            const done = scanned.includes(normalise(parcel.awb));
            return (
              <li key={parcel.shipmentId} className={cn("flex items-center gap-3 px-4 py-2.5 sm:px-5", !done && "bg-warning/5")}>
                {done ? <CheckCircle2 className="size-5 shrink-0 text-success" aria-hidden /> : <CircleDashed className="size-5 shrink-0 text-warning" aria-hidden />}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-sm font-semibold">{parcel.awb}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {parcel.orderNumber} · {parcel.destination}
                  </p>
                </div>
                <span className={cn("shrink-0 text-xs font-medium", done ? "text-success" : "text-warning")}>{done ? t("scanned") : t("missing")}</span>
              </li>
            );
          })}
        </ul>
        {extra.length > 0 && (
          <div className="border-t border-destructive/30 bg-destructive/5">
            <p className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-destructive sm:px-5">
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              {t("extraTitle")}
            </p>
            <ul className="divide-y divide-destructive/20">
              {extra.map((key) => (
                <li key={key} className="flex items-center gap-3 py-1 pr-2 pl-4 sm:pl-5">
                  <span className="min-w-0 flex-1 truncate font-mono text-sm font-semibold text-destructive">{key}</span>
                  <Button type="button" variant="ghost" className="size-11 text-destructive hover:text-destructive" onClick={() => unscan(key)} aria-label={`${t("unscan")} ${key}`}>
                    <X aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section aria-labelledby="handover-people-title" className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
        <h2 id="handover-people-title" className="text-base font-semibold">
          {t("peopleTitle")}
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="handover-driver">
              {t("driverName")} <span className="text-destructive" aria-hidden>*</span>
              <span className="sr-only">({t("required")})</span>
            </Label>
            <Input id="handover-driver" value={driverName} onChange={(event) => setDriverName(event.target.value)} onKeyDown={ignoreEnter} maxLength={120} autoComplete="off" disabled={busy} className="h-12 text-base" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="handover-plate">{t("vehiclePlate")}</Label>
            <Input id="handover-plate" value={vehiclePlate} onChange={(event) => setVehiclePlate(event.target.value)} onKeyDown={ignoreEnter} maxLength={40} autoComplete="off" autoCapitalize="characters" disabled={busy} className="h-12 font-mono text-base" />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="handover-receiver">
              {t("receivedBy", { courier: courierName })} <span className="text-destructive" aria-hidden>*</span>
              <span className="sr-only">({t("required")})</span>
            </Label>
            <Input id="handover-receiver" value={receivedByName} onChange={(event) => setReceivedByName(event.target.value)} onKeyDown={ignoreEnter} maxLength={120} autoComplete="off" disabled={busy} className="h-12 text-base" />
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">{t("signatureTitle")}</p>
          <SignaturePad onChange={setSignature} disabled={busy} />
        </div>
      </section>

      {confirming ? (
        <div role="alertdialog" aria-labelledby="handover-confirm-title" aria-describedby="handover-confirm-body" className="space-y-3 rounded-xl border-2 border-warning bg-warning/10 p-4">
          <p id="handover-confirm-title" className="flex items-center gap-2 text-base font-semibold text-warning">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            {t("confirmTitle")}
          </p>
          <p id="handover-confirm-body" className="text-sm">
            {t("confirmBody", { count: expected.length, courier: courierName })}
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button type="button" variant="outline" className="h-12" onClick={() => setConfirming(false)} disabled={busy}>
              {t("confirmBack")}
            </Button>
            <Button type="button" className="h-12" onClick={submit} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Handshake aria-hidden />}
              {t("confirmSubmit")}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" size="lg" className="h-14 w-full text-base" onClick={review} disabled={busy}>
          <Handshake className="size-5" aria-hidden />
          {t("submit")}
        </Button>
      )}
    </div>
  );
}
