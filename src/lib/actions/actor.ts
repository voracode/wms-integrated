import "server-only";

import { headers } from "next/headers";

import { clientIpFrom } from "@/lib/client-ip";
import { DomainError, type Actor } from "@/lib/domain";
import { formError, type FormState } from "@/lib/form-state";
import { assertPermission, ForbiddenError, UnauthenticatedError } from "@/lib/rbac/guards";
import type { Permission } from "@/lib/rbac/permissions";

/**
 * The signed-in user as a domain Actor. Server actions call this first: it checks
 * the permission (throws if missing) and captures who/where for the audit trail.
 * The domain service then re-checks permission and warehouse access itself.
 */
export async function currentActor(permission: Permission): Promise<Actor> {
  const session = await assertPermission(permission);
  const h = await headers();
  return {
    id: session.user.id,
    email: session.user.email ?? null,
    role: session.user.role,
    allWarehouses: session.user.allWarehouses,
    warehouseIds: session.user.warehouseIds,
    allBusinessUnits: session.user.allBusinessUnits,
    businessUnitIds: session.user.businessUnitIds,
    ipAddress: clientIpFrom(h),
    userAgent: h.get("user-agent"),
  };
}

/**
 * The database refuses to mix business units (wms_unit triggers). The services check units first, so reaching the
 * trigger means a path that forgot to: still an answer the user can read, not an error page.
 */
function unitMismatchAsDomainError(error: unknown): unknown {
  if (error instanceof Error && !(error instanceof DomainError) && /wms_unit[: ]/.test(error.message)) return new DomainError("businessUnitMismatch");
  return error;
}

/** A DomainError becomes a message the user can read; anything else is a bug and propagates. */
export function domainFormState(values: Record<string, string>, raw: unknown): FormState {
  const error = unitMismatchAsDomainError(raw);
  if (error instanceof DomainError) return formError(values, error.code, undefined, error.params);
  throw error;
}

/** A SKU or serial code is safe to show in a banner only if it is made of ordinary code characters. */
const SAFE_LABEL = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,39}$/;

/**
 * For actions that redirect back with `?error=<code>`: the code of a DomainError, else rethrow. Besides one number
 * (`n`), a SKU or serial label is carried across (`sku`), but only when it is plainly a code, so a banner can say
 * WHICH item is wrong without a URL ever being able to inject text.
 */
export function domainErrorCode(raw: unknown): { code: string; n?: number; sku?: string } {
  const error = unitMismatchAsDomainError(raw);
  if (error instanceof DomainError) {
    const numeric = Object.values(error.params).find((v): v is number => typeof v === "number");
    const label = error.params.sku ?? error.params.serial;
    return { code: error.code, n: numeric, sku: typeof label === "string" && SAFE_LABEL.test(label) ? label : undefined };
  }
  throw error;
}

export const errorQuery = (error: { code: string; n?: number; sku?: string }): string =>
  `error=${encodeURIComponent(error.code)}${error.n !== undefined ? `&n=${error.n}` : ""}${error.sku ? `&sku=${encodeURIComponent(error.sku)}` : ""}`;

/** Result of an action called directly from a client component (scanner screens). */
export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; params: Record<string, string | number> };

export async function toResult<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await work() };
  } catch (raw) {
    const error = unitMismatchAsDomainError(raw);
    if (error instanceof DomainError) return { ok: false, error: error.code, params: error.params };
    // A session that expired or a role that lost access mid-scan is an answer the screen can show,
    // not a crash that throws the operator onto the error page with a half-counted receipt.
    if (error instanceof UnauthenticatedError) return { ok: false, error: "unauthorized", params: {} };
    if (error instanceof ForbiddenError) return { ok: false, error: "forbidden", params: {} };
    throw error;
  }
}
