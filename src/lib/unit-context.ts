import "server-only";

import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";

import { getDb } from "./db";
import { DomainError } from "./domain";
import { getSession } from "./rbac/guards";

export const UNIT_COOKIE = "wms_unit";
/** Cookie / action value meaning group mode: every business unit the user may see, side by side. */
export const ALL_UNITS = "ALL";

export interface BusinessUnitSummary {
  id: string;
  code: string;
  name: string;
  logoUrl: string | null;
  accentColor: string | null;
}

export interface UnitScope {
  /** Units the user may switch between. */
  available: BusinessUnitSummary[];
  /** Selected unit id, or "ALL" (group mode). Empty when the user may see no unit. */
  selected: string;
  /** Unit ids to filter queries by (one id, or every available one in group mode). */
  ids: string[];
  /** The single selected unit; null in group mode or when none is available. */
  current: BusinessUnitSummary | null;
}

const summary = { id: true, code: true, name: true, logoUrl: true, accentColor: true } as const;

/** Active business units this user may see: every unit, or only the assigned ones. */
export const getAccessibleUnits = cache(async (): Promise<BusinessUnitSummary[]> => {
  const session = await getSession();
  if (!session) return [];
  const { allBusinessUnits, businessUnitIds } = session.user;
  return getDb().businessUnit.findMany({
    where: { isActive: true, ...(allBusinessUnits ? {} : { id: { in: businessUnitIds } }) },
    select: summary,
    orderBy: [{ isDefault: "desc" }, { code: "asc" }],
  });
});

/**
 * The business unit every screen is scoped to for this request. Like the warehouse cookie, the unit cookie is only a
 * preference: it is checked against the user's real access on every request, so a forged value cannot widen what
 * they see. Without a valid choice the unit of the user's default warehouse is used, else the first unit.
 */
export const getUnitScope = cache(async (): Promise<UnitScope> => {
  const [session, available] = await Promise.all([getSession(), getAccessibleUnits()]);
  const preferred = (await cookies()).get(UNIT_COOKIE)?.value;

  let selected: string | undefined;
  if (preferred === ALL_UNITS && available.length > 1) selected = ALL_UNITS;
  else if (preferred && available.some((u) => u.id === preferred)) selected = preferred;
  else {
    const defaultWarehouseId = session?.user.defaultWarehouseId;
    const home = defaultWarehouseId
      ? await getDb().warehouse.findUnique({ where: { id: defaultWarehouseId }, select: { businessUnitId: true } })
      : null;
    selected = available.find((u) => u.id === home?.businessUnitId)?.id ?? available[0]?.id;
  }

  if (!selected) return { available, selected: "", ids: [], current: null };
  return {
    available,
    selected,
    ids: selected === ALL_UNITS ? available.map((u) => u.id) : [selected],
    current: selected === ALL_UNITS ? null : (available.find((u) => u.id === selected) ?? null),
  };
});

/** Every unit the user may see, whatever is selected: what a record opened by id or a bulk action may touch. */
export async function visibleUnitIds(): Promise<string[]> {
  return (await getAccessibleUnits()).map((u) => u.id);
}

/** Prisma filter for rows owned by a unit (SKUs, suppliers, channels, brands, warehouses) in the current scope. */
export async function unitWhere(): Promise<{ businessUnitId: { in: string[] } }> {
  return { businessUnitId: { in: (await getUnitScope()).ids } };
}

/** Categories in scope: the group-wide ones (no unit) and those of the units in scope. */
export async function categoryUnitWhere(): Promise<{ OR: [{ businessUnitId: null }, { businessUnitId: { in: string[] } }] }> {
  return { OR: [{ businessUnitId: null }, { businessUnitId: { in: (await getUnitScope()).ids } }] };
}

/**
 * For a detail page opened by id: a record of a unit the user may not see does not exist for them. A record of
 * another unit they may see is shown (a link from group mode, a search result), whatever unit is selected.
 */
export async function requireVisibleUnit(businessUnitId: string | null | undefined): Promise<void> {
  if (businessUnitId === null) return; // group-wide (categories)
  const available = await getAccessibleUnits();
  if (!businessUnitId || !available.some((u) => u.id === businessUnitId)) notFound();
}

/** The same check for server actions: a DomainError instead of a 404. */
export async function assertVisibleUnit(businessUnitId: string | null | undefined): Promise<void> {
  if (businessUnitId === null) return;
  const available = await getAccessibleUnits();
  if (!businessUnitId || !available.some((u) => u.id === businessUnitId)) throw new DomainError("forbidden");
}

/**
 * The unit a new record is created in: the one chosen on the form (group mode), else the selected unit. Never the
 * database's default unit, which only exists so that code written before units keeps working.
 */
export async function resolveTargetUnit(requested?: string | null): Promise<string> {
  const scope = await getUnitScope();
  if (requested) {
    if (!scope.available.some((u) => u.id === requested)) throw new DomainError("forbidden");
    return requested;
  }
  if (!scope.current) throw new DomainError("businessUnitRequired");
  return scope.current.id;
}
