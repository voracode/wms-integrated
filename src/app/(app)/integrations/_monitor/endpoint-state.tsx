import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { isBreakerReason } from "@/lib/integration/breaker";
import { TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

export type EndpointState = "active" | "off" | "breaker";

/** The dispatcher words a circuit-breaker shutdown "Switched off after N failed deliveries in a row …" (dispatcher.ts). */

/** Active, switched off by a person, or switched off by the circuit breaker after repeated failures. */
export function endpointState(endpoint: { isActive: boolean; disabledAt: Date | null; disabledReason: string | null }): EndpointState {
  if (endpoint.isActive && !endpoint.disabledAt) return "active";
  return isBreakerReason(endpoint.disabledReason) ? "breaker" : "off";
}

/** Scheme and host of an endpoint URL. The path and query are left out on purpose: receivers often carry a token there. */
export function endpointHost(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

const TONE: Record<EndpointState, Tone> = { active: "success", off: "neutral", breaker: "danger" };
const DOT: Record<EndpointState, string> = { active: "bg-success", off: "bg-muted-foreground", breaker: "bg-destructive" };

/** Colour and a dot, and always the word: colour is never the only signal. */
export function EndpointStateBadge({ state, className }: { state: EndpointState; className?: string }) {
  const t = useTranslations("hub.endpointState");
  return (
    <Badge variant="outline" className={cn("gap-1.5 font-medium whitespace-nowrap", TONE_CLASSES[TONE[state]], className)}>
      <span className={cn("size-1.5 rounded-full", DOT[state])} aria-hidden />
      {t(state)}
    </Badge>
  );
}
