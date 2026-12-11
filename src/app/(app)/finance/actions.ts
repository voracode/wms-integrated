"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery } from "@/lib/actions/actor";
import { recordSettlement } from "@/lib/finance/intercompany";
import { closePeriod, reopenLatestPeriod } from "@/lib/finance/periods";
import { formValues, parseForm, type FormState } from "@/lib/form-state";
import { optionalText, uuid } from "@/lib/validation";

const BALANCES = "/finance/inter-unit";
const PERIODS = "/finance/periods";

const settlementSchema = z.object({
  kind: z.enum(["PAYMENT", "NETTING"]),
  payerUnitId: uuid,
  payeeUnitId: uuid,
  amount: z
    .string()
    .trim()
    .transform((v) => v.replace(",", "."))
    .refine((v) => /^\d{1,13}(\.\d{1,2})?$/.test(v) && Number(v) > 0, "positiveNumber")
    .transform(Number),
  settledOn: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "invalidDate"),
  reference: optionalText(120),
  notes: optionalText(1000),
});

export async function recordSettlementAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("finance.manage");
  const values = formValues(formData);
  const parsed = parseForm(settlementSchema, values);
  if (!parsed.ok) return parsed.state;
  try {
    await recordSettlement(actor, parsed.data);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(BALANCES);
  redirect(`${BALANCES}?notice=${parsed.data.kind === "PAYMENT" ? "settlementPaid" : "settlementNetted"}`);
}

const closeSchema = z.object({
  businessUnitId: uuid,
  month: z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "invalidDate"),
  notes: optionalText(1000),
});

export async function closePeriodAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("finance.manage");
  const values = formValues(formData);
  const parsed = parseForm(closeSchema, values);
  if (!parsed.ok) return parsed.state;
  try {
    await closePeriod(actor, parsed.data);
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(PERIODS);
  redirect(`${PERIODS}?notice=periodClosed`);
}

/** Plain form: unit id and a reason. */
export async function reopenPeriodAction(formData: FormData): Promise<void> {
  const actor = await currentActor("finance.manage");
  const unitId = String(formData.get("businessUnitId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500);
  if (!uuid.safeParse(unitId).success) redirect(PERIODS);
  try {
    await reopenLatestPeriod(actor, unitId, reason);
  } catch (error) {
    redirect(`${PERIODS}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(PERIODS);
  redirect(`${PERIODS}?notice=periodReopened`);
}
