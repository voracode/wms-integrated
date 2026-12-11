"use client";

import { useTranslations } from "next-intl";

/** Turns a domain error code (and its parameters) from a server action into a message in the user's language. */
export function useErrorText(): (code: string, params?: Record<string, string | number>) => string {
  const tErrors = useTranslations("errors");
  return (code, params = {}) =>
    tErrors.has(code as never) ? (tErrors as unknown as (key: string, values?: object) => string)(code, params) : tErrors("generic");
}

/** One short beep: `ok` is a higher, shorter tone than a rejection. Silent where audio is unavailable. */
export function beep(ok: boolean): void {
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
