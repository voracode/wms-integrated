import { randomBytes } from "node:crypto";

import bcrypt from "bcryptjs";

import { getDb } from "../../db";
import type { Actor } from "../../domain";

import type { ApiPrincipal } from "./auth";

/**
 * Domain services record WHO acted (a user row). REST calls have no person, so they act as one fixed, switched-off
 * "integration" user: it cannot sign in (inactive, password nobody knows), and every audit row it writes also carries the
 * API key id and request id of the real caller. Its role is the warehouse-manager role, limited to the warehouses of
 * the key's business unit; what a caller may actually do is decided by the SCOPES of its key (checked before any service
 * is called), and the services re-check the role as usual.
 */
export const INTEGRATION_USER_EMAIL = "integration@wms.local";

let cachedId: string | undefined;

async function integrationUserId(): Promise<string> {
  if (cachedId) return cachedId;
  const db = getDb();
  const existing = await db.user.findUnique({ where: { email: INTEGRATION_USER_EMAIL }, select: { id: true } });
  if (existing) return (cachedId = existing.id);
  try {
    const created = await db.user.create({
      data: {
        email: INTEGRATION_USER_EMAIL,
        name: "Integration Hub",
        passwordHash: await bcrypt.hash(randomBytes(32).toString("hex"), 4),
        role: "WAREHOUSE_MANAGER",
        isActive: false,
        allWarehouses: true,
      },
      select: { id: true },
    });
    return (cachedId = created.id);
  } catch (error) {
    // Two first requests at once: the other one created it.
    if ((error as { code?: string }).code !== "P2002") throw error;
    const row = await db.user.findUniqueOrThrow({ where: { email: INTEGRATION_USER_EMAIL }, select: { id: true } });
    return (cachedId = row.id);
  }
}

/**
 * The integration user acting for one key. It reaches the warehouses of the key's business unit and nothing else, so the
 * domain services' own warehouse checks refuse a document of another unit even if a lookup were to let one through.
 */
export async function apiActor(principal: ApiPrincipal, requestId: string, ip: string | null): Promise<Actor> {
  const [id, warehouses] = await Promise.all([
    integrationUserId(),
    getDb().warehouse.findMany({ where: { businessUnitId: principal.businessUnitId, isActive: true }, select: { id: true } }),
  ]);
  return {
    id,
    email: INTEGRATION_USER_EMAIL,
    role: "WAREHOUSE_MANAGER",
    allWarehouses: false,
    warehouseIds: warehouses.map((w) => w.id),
    allBusinessUnits: false,
    businessUnitIds: [principal.businessUnitId],
    ipAddress: ip,
    userAgent: `api-key:${principal.name}`.slice(0, 400),
    source: "API",
    apiKeyId: principal.keyId,
    requestId,
  };
}
