import "server-only";

import { cookies } from "next/headers";
import { cache } from "react";

import { getDb } from "./db";
import { getSession } from "./rbac/guards";
import { getUnitScope } from "./unit-context";

export const WAREHOUSE_COOKIE = "wms_warehouse";
/** Cookie / action value meaning "aggregate across everything I may see". */
export const ALL_WAREHOUSES = "ALL";

export interface WarehouseSummary {
  id: string;
  code: string;
  name: string;
  businessUnitId: string;
}

export interface WarehouseScope {
  /** Warehouses the user may switch between. */
  available: WarehouseSummary[];
  /** Selected warehouse id, or "ALL". */
  selected: string;
  /** Warehouse ids to filter queries by (one id, or every available one). */
  ids: string[];
  /** The single selected warehouse; null when viewing ALL or when none is assigned. */
  current: WarehouseSummary | null;
}

/**
 * Active warehouses this user may use (all of them, or only the assigned ones) inside the business unit in scope: in
 * group mode, those of every unit they may see.
 */
export const getAccessibleWarehouses = cache(async (): Promise<WarehouseSummary[]> => {
  const [session, units] = await Promise.all([getSession(), getUnitScope()]);
  if (!session) return [];
  const { allWarehouses, warehouseIds } = session.user;

  return getDb().warehouse.findMany({
    where: { isActive: true, businessUnitId: { in: units.ids }, ...(allWarehouses ? {} : { id: { in: warehouseIds } }) },
    select: { id: true, code: true, name: true, businessUnitId: true },
    orderBy: { name: "asc" },
  });
});

/**
 * Active warehouses of one business unit that this user may use, whatever unit is selected: for a record of that unit
 * opened by id (a SKU's per-warehouse settings), whose warehouses are the only ones it can be stocked in.
 */
export async function getUserWarehousesOfUnit(businessUnitId: string): Promise<WarehouseSummary[]> {
  const session = await getSession();
  if (!session) return [];
  const { allWarehouses, warehouseIds } = session.user;
  return getDb().warehouse.findMany({
    where: { isActive: true, businessUnitId, ...(allWarehouses ? {} : { id: { in: warehouseIds } }) },
    select: { id: true, code: true, name: true, businessUnitId: true },
    orderBy: { name: "asc" },
  });
}

/**
 * The warehouse context for this request. The cookie is only a preference: it is
 * validated against the user's real access on every request, so a forged or
 * stale value can never widen what they see.
 */
export const getWarehouseScope = cache(async (): Promise<WarehouseScope> => {
  const [session, available] = await Promise.all([getSession(), getAccessibleWarehouses()]);
  const preferred = (await cookies()).get(WAREHOUSE_COOKIE)?.value;

  let selected: string | undefined;
  if (preferred === ALL_WAREHOUSES && available.length > 1) selected = ALL_WAREHOUSES;
  else if (preferred && available.some((w) => w.id === preferred)) selected = preferred;
  else if (session?.user.defaultWarehouseId && available.some((w) => w.id === session.user.defaultWarehouseId)) {
    selected = session.user.defaultWarehouseId;
  } else selected = available[0]?.id;

  if (!selected) return { available, selected: "", ids: [], current: null };

  return {
    available,
    selected,
    ids: selected === ALL_WAREHOUSES ? available.map((w) => w.id) : [selected],
    current: selected === ALL_WAREHOUSES ? null : (available.find((w) => w.id === selected) ?? null),
  };
});
