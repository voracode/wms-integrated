import type { Brand, BusinessUnit } from "../../src/generated/prisma/client";
import type { Db } from "./context";

export type BusinessUnitCode = "VRK" | "BRD" | "TTD" | "LIC";

interface BusinessUnitSpec {
  code: BusinessUnitCode;
  name: string;
  legalName: string;
  logoUrl: string;
  accentColor: string;
  isDefault: boolean;
}

/**
 * The companies of the Vorakai group. The migration that introduced business units creates the same four rows;
 * the seed only fills them in on a database where they are missing and never overwrites what an administrator
 * changed (legal name, tax id, colours). Vorakai is the default unit: rows created without a unit fall into it.
 */
const BUSINESS_UNIT_SPECS: BusinessUnitSpec[] = [
  { code: "VRK", name: "Vorakai", legalName: "Vorakai, Lda", logoUrl: "/brand/vrk.png", accentColor: "#E3262B", isDefault: true },
  { code: "BRD", name: "Branditall", legalName: "Branditall", logoUrl: "/brand/brd.png", accentColor: "#F2862E", isDefault: false },
  { code: "TTD", name: "The Tradies", legalName: "The Tradies", logoUrl: "/brand/ttd.webp", accentColor: "#E94E45", isDefault: false },
  { code: "LIC", name: "Licensing", legalName: "Licensing", logoUrl: "/brand/lic.png", accentColor: "#E31E24", isDefault: false },
];

export async function seedBusinessUnits(db: Db): Promise<Record<BusinessUnitCode, BusinessUnit>> {
  const units = {} as Record<BusinessUnitCode, BusinessUnit>;
  const hasDefault = (await db.businessUnit.count({ where: { isDefault: true } })) > 0;
  for (const spec of BUSINESS_UNIT_SPECS) {
    units[spec.code] = await db.businessUnit.upsert({
      where: { code: spec.code },
      create: { ...spec, isDefault: spec.isDefault && !hasDefault },
      update: {},
    });
  }
  return units;
}

/**
 * Brand code from a brand name: upper case, every run of other characters becomes one "-". The migration that
 * turned the free-text brands into Brand rows uses the same rule, so seed and migration agree on codes.
 */
export function brandCode(name: string): string {
  return name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

/** The brand of a unit with this name, created on first use. */
export async function upsertBrand(db: Db, businessUnitId: string, name: string): Promise<Brand> {
  const code = brandCode(name);
  if (!code) throw new Error(`Brand name "${name}" has no letters or digits`);
  return db.brand.upsert({
    where: { businessUnitId_code: { businessUnitId, code } },
    create: { businessUnitId, code, name: name.trim() },
    update: {},
  });
}
