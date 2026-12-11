import "server-only";

import type { Prisma } from "@/generated/prisma/client";

import { getDb } from "../db";
import { auditAs, DomainError, requireCan, type Actor } from "../domain";

import { definitionOf, parseSettingInput, SETTING_DEFINITIONS, settingToInput, SettingInvalid, type SettingDefinition } from "./setting-definitions";

/**
 * System settings (SUPER_ADMIN). Only keys listed in `setting-definitions.ts` can be read or written here, every value
 * is validated by its definition, and each change leaves an audit row with the old and the new value.
 */

export interface SettingRow {
  definition: SettingDefinition;
  value: unknown;
  /** The value as the form field shows it. */
  input: string;
  /** False = no row yet, the code's fallback applies. */
  stored: boolean;
  description: string | null;
  updatedAt: Date | null;
  updatedBy: string | null;
}

export async function listSettings(actor: Actor): Promise<SettingRow[]> {
  requireCan(actor, "settings.manage");
  const rows = await getDb().systemSetting.findMany({
    where: { key: { in: SETTING_DEFINITIONS.map((d) => d.key) } },
    select: { key: true, value: true, description: true, updatedAt: true, updatedBy: { select: { email: true } } },
  });
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return SETTING_DEFINITIONS.map((definition) => {
    const row = byKey.get(definition.key);
    const value = row ? row.value : definition.fallback;
    return { definition, value, input: settingToInput(definition, value), stored: Boolean(row), description: row?.description ?? null, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy?.email ?? null };
  });
}

export async function updateSetting(actor: Actor, key: string, raw: string): Promise<void> {
  requireCan(actor, "settings.manage");
  const definition = definitionOf(key);
  if (!definition) throw new DomainError("notFound");
  let value: unknown;
  try {
    value = parseSettingInput(definition, raw);
  } catch (error) {
    if (error instanceof SettingInvalid) throw new DomainError(`setting${error.reason[0]!.toUpperCase()}${error.reason.slice(1)}`, { key });
    throw error;
  }

  await getDb().$transaction(async (tx) => {
    const before = await tx.systemSetting.findUnique({ where: { key }, select: { value: true } });
    await tx.systemSetting.upsert({
      where: { key },
      create: { key, value: value as Prisma.InputJsonValue, updatedById: actor.id },
      update: { value: value as Prisma.InputJsonValue, updatedById: actor.id },
    });
    await auditAs(tx, actor, {
      action: "setting.update", entityType: "SystemSetting", entityId: key,
      ...(before ? { before: before.value as Prisma.InputJsonValue } : {}), after: value as Prisma.InputJsonValue, metadata: { key },
    });
  });
}
