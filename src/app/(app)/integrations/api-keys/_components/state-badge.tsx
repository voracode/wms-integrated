import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { isBreakerReason } from "@/lib/integration/breaker";
import { TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

export type HubState = "active" | "expired" | "revoked" | "off" | "breaker";

const TONE: Record<HubState, Tone> = { active: "success", expired: "warning", revoked: "danger", off: "neutral", breaker: "danger" };

const DOT: Record<Tone, string> = {
  neutral: "bg-muted-foreground",
  progress: "bg-brand-teal",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
};

/** Active / Expired / Revoked / Off / Circuit breaker open: a word plus a dot, so colour is never the only signal. */
export function StateBadge({ state, className }: { state: HubState; className?: string }) {
  const t = useTranslations("hubAdmin.state");
  const tone = TONE[state];
  return (
    <Badge variant="outline" className={cn("gap-1.5 font-medium whitespace-nowrap", TONE_CLASSES[tone], className)}>
      <span className={cn("size-1.5 rounded-full", DOT[tone])} aria-hidden />
      {t(state)}
    </Badge>
  );
}

interface KeyStateInput {
  isActive: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/** The state of an API key: revoked beats expired beats switched off. */
export function apiKeyState(key: KeyStateInput, now: Date): HubState {
  if (key.revokedAt) return "revoked";
  if (key.expiresAt && key.expiresAt.getTime() <= now.getTime()) return "expired";
  return key.isActive ? "active" : "off";
}

interface EndpointStateInput {
  isActive: boolean;
  disabledAt: Date | null;
  disabledReason: string | null;
}

/** The dispatcher words its automatic switch-off this way (see dispatcher.ts); an administrator's own switch-off reads differently. */

/** The state of a webhook endpoint: on, switched off by a person (or never switched on), or stopped by the circuit breaker. */
export function endpointState(endpoint: EndpointStateInput): HubState {
  if (endpoint.isActive && !endpoint.disabledAt) return "active";
  return isBreakerReason(endpoint.disabledReason) ? "breaker" : "off";
}
