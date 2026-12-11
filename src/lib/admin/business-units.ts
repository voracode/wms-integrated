import { getDb } from "../db";
import { auditAs, DomainError, requireCan, type Actor } from "../domain";

/**
 * Administration of the group's business units (the companies: Vorakai, Branditall, …). Only a user who sees every unit
 * and may change system settings (a super administrator) manages them. A unit's code is its identity in document
 * numbers, SKU codes and integrations: it is set once, at creation. The default unit (where rows created without a unit
 * land) can never be switched off.
 */

export interface BusinessUnitInput {
  /** Only read on create. */
  code?: string;
  name: string;
  legalName: string;
  taxId: string | null;
  logoUrl: string | null;
  accentColor: string | null;
  currency: string;
  isActive: boolean;
}

const AUDITED = ["code", "name", "legalName", "taxId", "logoUrl", "accentColor", "currency", "isActive"] as const;

function requireGroupAdmin(actor: Actor): void {
  requireCan(actor, "settings.manage");
  if (!(actor.allBusinessUnits ?? actor.allWarehouses)) throw new DomainError("forbidden");
}

function clean(input: BusinessUnitInput) {
  if (input.accentColor && !/^#[0-9A-Fa-f]{6}$/.test(input.accentColor)) throw new DomainError("businessUnitAccentInvalid");
  if (!/^[A-Z]{3}$/.test(input.currency)) throw new DomainError("businessUnitCurrencyInvalid");
  return {
    name: input.name.trim(),
    legalName: input.legalName.trim(),
    taxId: input.taxId?.trim() || null,
    logoUrl: input.logoUrl?.trim() || null,
    accentColor: input.accentColor ? input.accentColor.toUpperCase() : null,
    currency: input.currency,
    isActive: input.isActive,
  };
}

const pickAudited = (row: Record<string, unknown>) => Object.fromEntries(AUDITED.map((k) => [k, row[k] ?? null]));

export async function createBusinessUnit(actor: Actor, input: BusinessUnitInput): Promise<{ id: string }> {
  requireGroupAdmin(actor);
  const code = (input.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(code)) throw new DomainError("businessUnitCodeInvalid");
  const data = clean(input);
  try {
    return await getDb().$transaction(async (tx) => {
      const created = await tx.businessUnit.create({ data: { ...data, code }, select: { id: true } });
      await auditAs(tx, actor, { action: "businessUnit.create", entityType: "BusinessUnit", entityId: created.id, after: pickAudited({ ...data, code }) });
      return created;
    });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "P2002") throw new DomainError("businessUnitDuplicate");
    throw error;
  }
}

export async function updateBusinessUnit(actor: Actor, id: string, input: BusinessUnitInput): Promise<void> {
  requireGroupAdmin(actor);
  const data = clean(input);
  await getDb().$transaction(async (tx) => {
    const before = await tx.businessUnit.findUnique({ where: { id } });
    if (!before) throw new DomainError("notFound");
    if (before.isDefault && !data.isActive) throw new DomainError("businessUnitDefaultInactive");
    const after = await tx.businessUnit.update({ where: { id }, data });
    await auditAs(tx, actor, { action: "businessUnit.update", entityType: "BusinessUnit", entityId: id, before: pickAudited(before), after: pickAudited(after) });
  });
}
