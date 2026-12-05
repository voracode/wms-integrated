import type { ZoneType } from "@/generated/prisma/client";

import type { Tx } from "../db";
import { DomainError } from "../domain";

/** The first active bin (by code) of an active zone of the given type: the outbound staging area, the returns bin… */
export async function findBinOfZoneType(tx: Tx, warehouseId: string, type: ZoneType, errorCode: string): Promise<{ id: string; code: string }> {
  const bin = await tx.bin.findFirst({
    where: { warehouseId, status: "ACTIVE", zone: { type, isActive: true } },
    orderBy: { code: "asc" },
    select: { id: true, code: true },
  });
  if (!bin) throw new DomainError(errorCode);
  return bin;
}

export const findStagingBin = (tx: Tx, warehouseId: string) => findBinOfZoneType(tx, warehouseId, "STAGING", "noStagingBin");
export const findReturnsBin = (tx: Tx, warehouseId: string) => findBinOfZoneType(tx, warehouseId, "RETURNS", "noReturnsBin");

/** A signature drawn on a pad, as a PNG data URL: bounded so it cannot be abused as free storage. */
export const MAX_SIGNATURE_LENGTH = 150_000;
export function isValidSignature(value: string | null | undefined): boolean {
  return !value || (value.length <= MAX_SIGNATURE_LENGTH && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value));
}

/** Scanned codes compare case-insensitively and ignore surrounding whitespace. */
export const normalizeCode = (value: string): string => value.trim().toUpperCase();
