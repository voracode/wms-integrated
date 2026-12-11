import type { FormState } from "@/lib/form-state";

/**
 * Shared by the API-key and webhook administration screens.
 *
 * `HubFormState` is the result of a server action that may carry a secret. The secret (a full API key or a webhook
 * signing secret) exists ONLY in this in-memory result: it is never put in a URL, a cookie or a redirect, and it is
 * dropped as soon as the page that received it is left.
 */
export interface HubFormState extends FormState {
  /** A secret to show exactly once. */
  secret?: string;
  /** The delivery created by a test event. */
  deliveryId?: string;
}

export const initialHubState: HubFormState = { status: "idle" };

export const INTEGRATION_SYSTEMS = ["ERP", "ACCOUNTING", "MARKETPLACE", "TMS"] as const;

/** The ticked boxes of a checklist whose fields are named `<prefix><value>` (an unticked box is simply absent). */
export function checkedValues(values: Record<string, string>, prefix: string): string[] {
  return Object.entries(values)
    .filter(([name, value]) => name.startsWith(prefix) && value === "on")
    .map(([name]) => name.slice(prefix.length));
}
