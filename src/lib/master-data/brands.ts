import type { Tx } from "../db";

/**
 * Brand code from a brand name: upper case, every run of other characters becomes one "-". The migration that turned
 * the free-text brands into Brand rows uses the same rule, so codes agree wherever a brand was first seen.
 */
export function brandCode(name: string): string {
  return name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

/**
 * The Brand row of a unit for a brand name typed on a SKU, created on first use; null for no brand (or a name with
 * no letters or digits). The SKU keeps the typed name too, until brands get their own screen.
 */
export async function brandIdFor(tx: Tx, businessUnitId: string, name: string | null | undefined): Promise<string | null> {
  const code = name ? brandCode(name) : "";
  if (!name || !code) return null;
  const brand = await tx.brand.upsert({
    where: { businessUnitId_code: { businessUnitId, code } },
    create: { businessUnitId, code, name: name.trim().slice(0, 120) },
    update: {},
    select: { id: true },
  });
  return brand.id;
}
