"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { audit, pick, snapshot } from "@/lib/actions/context";
import { getDb } from "@/lib/db";
import { formError, formValues, parseForm, uniqueViolation, type FormState } from "@/lib/form-state";
import { assertPermission } from "@/lib/rbac/guards";
import { checkbox, code, isUuid, optionalText, text } from "@/lib/validation";

const LIST = "/master-data/couriers";
const AUDITED = ["code", "name", "trackingUrlTemplate", "tmsCarrierCode", "serviceLevels", "isActive"] as const;

/** Where the waybill number goes in a tracking link. */
const AWB_TOKEN = "{awb}";
/** A service level is a code like SAME_DAY: it is chosen on shipping labels and checked against this list. */
const SERVICE_LEVEL = /^[A-Z][A-Z0-9_]{0,39}$/;
const MAX_SERVICE_LEVELS = 10;

/**
 * "same day, Standard; ECONOMY" → ["SAME_DAY", "STANDARD", "ECONOMY"]. Names are normalised (upper case, spaces and
 * hyphens become underscores) and de-duplicated; anything that is still not a plain code is refused.
 */
const serviceLevels = z
  .string()
  .trim()
  .max(400, "maxLength:400")
  .transform((value, ctx) => {
    const levels = [
      ...new Set(
        value
          .split(/[,;\n]+/)
          .map((part) => part.trim().replace(/[\s-]+/g, "_").toUpperCase())
          .filter(Boolean),
      ),
    ];
    if (levels.length > MAX_SERVICE_LEVELS || levels.some((level) => !SERVICE_LEVEL.test(level))) {
      ctx.addIssue({ code: "custom", message: "serviceLevelsInvalid" });
      return z.NEVER;
    }
    return levels;
  });

/**
 * Optional link template: https only, no credentials in it, and it must say where the waybill number goes. Empty = none.
 * Checked as a real URL with a sample number in place of the token.
 */
const trackingUrlTemplate = z
  .string()
  .trim()
  .max(500, "maxLength:500")
  .transform((value, ctx) => {
    if (value === "") return null;
    if (!value.toLowerCase().startsWith("https://")) {
      ctx.addIssue({ code: "custom", message: "trackingUrlHttps" });
      return z.NEVER;
    }
    if (!value.includes(AWB_TOKEN)) {
      ctx.addIssue({ code: "custom", message: "trackingUrlAwb" });
      return z.NEVER;
    }
    try {
      const url = new URL(value.replaceAll(AWB_TOKEN, "AWB123456"));
      if (url.protocol !== "https:" || url.hostname === "" || url.username !== "" || url.password !== "") throw new TypeError("not a plain https link");
    } catch {
      ctx.addIssue({ code: "custom", message: "trackingUrlInvalid" });
      return z.NEVER;
    }
    return value;
  });

const courierSchema = z.object({
  code: code(30),
  name: text(120),
  trackingUrlTemplate,
  tmsCarrierCode: optionalText(60),
  serviceLevels,
  isActive: checkbox,
});

export async function createCourierAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const parsed = parseForm(courierSchema, values);
  if (!parsed.ok) return parsed.state;

  let id: string;
  try {
    id = await getDb().$transaction(async (tx) => {
      const created = await tx.courier.create({ data: parsed.data });
      await audit(tx, session, { action: "courier.create", entityType: "Courier", entityId: created.id, after: snapshot(pick(created, AUDITED)) });
      return created.id;
    });
  } catch (error) {
    if (uniqueViolation(error)) return formError(values, "duplicateCode", { code: "duplicate" });
    throw error;
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=created`);
}

export async function updateCourierAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await assertPermission("masterdata.manage");
  const values = formValues(formData);
  const id = values.id ?? "";
  // The code is the courier's identity on labels, manifests and in the REST API (awb numbers are built from it): it is
  // fixed at creation, so it is not even read here. Whatever a hand-made request sends for it is ignored.
  const parsed = parseForm(courierSchema.omit({ code: true }), values);
  if (!parsed.ok) return parsed.state;

  const db = getDb();
  const existing = isUuid(id) ? await db.courier.findUnique({ where: { id } }) : null;
  if (!existing) return formError(values, "notFound");

  await db.$transaction(async (tx) => {
    const updated = await tx.courier.update({ where: { id }, data: parsed.data });
    await audit(tx, session, {
      action: "courier.update",
      entityType: "Courier",
      entityId: id,
      before: snapshot(pick(existing, AUDITED)),
      after: snapshot(pick(updated, AUDITED)),
    });
  });

  revalidatePath(LIST);
  redirect(`${LIST}/${id}?notice=updated`);
}
