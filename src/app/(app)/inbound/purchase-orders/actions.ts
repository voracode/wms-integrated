"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery } from "@/lib/actions/actor";
import { getDb } from "@/lib/db";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import { parseIndexedLines, purchaseOrderHeaderSchema } from "@/lib/inbound/po-schema";
import { cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, releasePurchaseOrder } from "@/lib/inbound/purchase-orders";
import { assertPermission } from "@/lib/rbac/guards";
import { unitWhere } from "@/lib/unit-context";
import { isUuid } from "@/lib/validation";

const LIST = "/inbound/purchase-orders";

export async function createPurchaseOrderAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("inbound.po.manage");
  const values = formValues(formData);

  const header = parseForm(purchaseOrderHeaderSchema, values);
  if (!header.ok) return header.state;
  const { lines, invalidRows } = parseIndexedLines(values);
  if (invalidRows.length > 0) return formError(values, "poLineInvalid", { lines: "invalidValue" });
  if (lines.length === 0) return formError(values, "poNeedsLines", { lines: "required" });

  let created: { id: string };
  try {
    created = await createPurchaseOrder(actor, {
      supplierId: header.data.supplierId,
      warehouseId: header.data.warehouseId,
      expectedDate: header.data.expectedDate,
      notes: header.data.notes,
      release: header.data.release,
      lines: lines.map((l) => ({ skuId: l.skuId, qty: l.qty, unitCost: l.unitCost })),
    });
  } catch (error) {
    return domainFormState(values, error);
  }

  revalidatePath(LIST);
  redirect(`${LIST}/${created.id}?notice=created`);
}

/** release / cancel / close share one shape: act on the PO, then come back to it with a banner. */
async function transition(
  formData: FormData,
  run: (actor: Awaited<ReturnType<typeof currentActor>>, id: string) => Promise<void>,
  notice: string,
): Promise<never> {
  const actor = await currentActor("inbound.po.manage");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/${id}`;

  try {
    await run(actor, id);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  revalidatePath(page);
  redirect(`${page}?notice=${notice}`);
}

export async function releasePurchaseOrderAction(formData: FormData): Promise<void> {
  await transition(formData, releasePurchaseOrder, "poReleased");
}

export async function cancelPurchaseOrderAction(formData: FormData): Promise<void> {
  await transition(formData, cancelPurchaseOrder, "poCancelled");
}

export async function closePurchaseOrderAction(formData: FormData): Promise<void> {
  await transition(formData, closePurchaseOrder, "poClosed");
}

// ── SKU picker for the line editor (called from the browser as the user types) ──

export interface SkuSuggestion {
  id: string;
  code: string;
  name: string;
  uom: string;
  /** Contract cost for the chosen supplier when there is one, else the SKU's standard cost. */
  unitCost: string;
}

const searchSchema = z.object({ q: z.string().trim().min(2).max(64), supplierId: z.string().optional() });

export async function searchSkusForPoAction(query: string, supplierId: string): Promise<SkuSuggestion[]> {
  await assertPermission("inbound.po.manage");
  const parsed = searchSchema.safeParse({ q: query, supplierId });
  if (!parsed.success) return [];

  const like = { contains: parsed.data.q, mode: "insensitive" as const };
  const skus = await getDb().sku.findMany({
    where: {
      status: "ACTIVE",
      // SKUs of the chosen supplier's unit (a unit buys only its own SKUs); before a supplier is chosen, of the units in scope.
      ...(await unitWhere()),
      ...(isUuid(parsed.data.supplierId) ? { businessUnit: { suppliers: { some: { id: parsed.data.supplierId } } } } : {}),
      OR: [{ code: like }, { name: like }, { barcodes: { some: { barcode: { contains: parsed.data.q } } } }],
    },
    orderBy: { code: "asc" },
    take: 8,
    select: {
      id: true, code: true, name: true, baseUom: true, standardCost: true,
      suppliers: isUuid(parsed.data.supplierId) ? { where: { supplierId: parsed.data.supplierId }, select: { unitCost: true }, take: 1 } : false,
    },
  });

  return skus.map((s) => ({
    id: s.id,
    code: s.code,
    name: s.name,
    uom: s.baseUom,
    unitCost: (s.suppliers?.[0]?.unitCost ?? s.standardCost).toFixed(4),
  }));
}
