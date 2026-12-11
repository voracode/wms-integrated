import "server-only";

import type { Session } from "next-auth";
import { redirect } from "next/navigation";
import { cache } from "react";

import { auth } from "@/auth";

import { can, type Permission } from "./permissions";

export type AppSession = Session & { user: Session["user"] };

export class UnauthenticatedError extends Error {
  constructor() {
    super("Authentication required");
    this.name = "UnauthenticatedError";
  }
}

export class ForbiddenError extends Error {
  constructor(detail: string) {
    super(`Forbidden: ${detail}`);
    this.name = "ForbiddenError";
  }
}

/** The current session, memoised for the duration of one request. */
export const getSession = cache(async (): Promise<AppSession | null> => {
  const session = await auth();
  return session?.user?.id ? (session as AppSession) : null;
});

// ── for pages, layouts and route-level code (redirect on failure) ────────────

export async function requireSession(): Promise<AppSession> {
  const session = await getSession();
  if (!session) redirect("/login");
  return session;
}

/** Defence in depth behind proxy.ts: pages re-check before rendering data. */
export async function requirePermission(permission: Permission): Promise<AppSession> {
  const session = await requireSession();
  if (session.user.mustChangePassword) redirect("/account/password");
  if (!can(session.user.role, permission)) redirect("/forbidden");
  return session;
}

// ── for server actions and route handlers (throw on failure) ─────────────────

/** Every mutating server action starts with this. Hiding a button is not security. */
export async function assertPermission(permission: Permission): Promise<AppSession> {
  const session = await getSession();
  if (!session) throw new UnauthenticatedError();
  if (session.user.mustChangePassword) throw new ForbiddenError("password change required");
  if (!can(session.user.role, permission)) throw new ForbiddenError(`missing permission ${permission}`);
  return session;
}

// ── warehouse scoping ────────────────────────────────────────────────────────

type WarehouseClaims = Pick<AppSession["user"], "allWarehouses" | "warehouseIds">;

/** May this user act inside the warehouse? (Active / inactive state is checked separately.) */
export function hasWarehouseAccess(user: WarehouseClaims, warehouseId: string): boolean {
  return user.allWarehouses || user.warehouseIds.includes(warehouseId);
}

/** Server-action guard for anything keyed to a warehouse id received from the client. */
export async function assertWarehouseAccess(warehouseId: string): Promise<AppSession> {
  const session = await getSession();
  if (!session) throw new UnauthenticatedError();
  if (session.user.mustChangePassword) throw new ForbiddenError("password change required");
  if (!hasWarehouseAccess(session.user, warehouseId)) throw new ForbiddenError("no access to this warehouse");
  return session;
}
