"use server";

import { randomBytes } from "node:crypto";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { currentActor, domainErrorCode, domainFormState, errorQuery } from "@/lib/actions/actor";
import { getDb } from "@/lib/db";
import { formError, formValues, parseForm, type FormState } from "@/lib/form-state";
import { allocateOrder, allocateWaitingOrders, cancelOrder, closeOrderShort, createSalesOrder, MAX_ORDER_LINES } from "@/lib/outbound/orders";
import { createWave } from "@/lib/outbound/picking";
import { getSession, hasWarehouseAccess } from "@/lib/rbac/guards";
import { checkbox, isUuid, oneOf, optionalEmail, optionalNum, optionalText, optionalUuid, text, uuid } from "@/lib/validation";
import { getWarehouseScope } from "@/lib/warehouse-context";

const LIST = "/outbound/orders";
const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;

// ── create ───────────────────────────────────────────────────────────────────

const headerSchema = z.object({
  warehouseId: uuid,
  salesChannelId: uuid,
  externalOrderId: z.string().trim().max(100, "maxLength:100"),
  priority: oneOf(PRIORITIES),
  customerName: text(120),
  customerEmail: optionalEmail,
  customerPhone: optionalText(40),
  shipToName: text(120),
  shipToPhone: optionalText(40),
  shipToLine1: text(200),
  shipToLine2: optionalText(200),
  shipToCity: optionalText(80),
  shipToMunicipality: optionalText(80),
  shipToPostalCode: optionalText(20),
  shipToCountry: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, "invalidValue")
    .transform((value) => value.toUpperCase()),
  preferredCourierId: optionalUuid,
  shippingFee: optionalNum({ min: 0, max: 1_000_000 }),
  notes: optionalText(1000),
  allocate: checkbox,
});

interface ParsedLine {
  skuId: string;
  qty: number;
  unitPrice?: number;
}

/** line_skuId_0 / line_qty_0 / line_price_0 … rows from the order form; empty rows are ignored. */
function parseLines(values: Record<string, string>): { lines: ParsedLine[]; invalid: boolean } {
  const rows = new Map<number, { skuId: string; qty: string; price: string; pending: boolean }>();
  for (const [key, value] of Object.entries(values)) {
    const match = /^line_(skuId|qty|price|pending)_(\d{1,4})$/.exec(key);
    if (!match) continue;
    const index = Number(match[2]);
    if (index >= MAX_ORDER_LINES) return { lines: [], invalid: true };
    const row = rows.get(index) ?? { skuId: "", qty: "", price: "", pending: false };
    if (match[1] === "skuId") row.skuId = value.trim();
    else if (match[1] === "pending") row.pending = value === "1";
    else if (match[1] === "price") row.price = value.trim().replace(",", ".");
    else row.qty = value.trim().replace(",", ".");
    rows.set(index, row);
  }

  const lines: ParsedLine[] = [];
  let invalid = false;
  for (const index of [...rows.keys()].sort((a, b) => a - b)) {
    const row = rows.get(index)!;
    // Text typed in the SKU box but never chosen from the list is a mistake to report, not a row to drop.
    if (row.pending) {
      invalid = true;
      continue;
    }
    if (!row.skuId && !row.qty) continue;
    const priceOk = row.price === "" || /^\d{1,9}(\.\d{1,4})?$/.test(row.price);
    if (!isUuid(row.skuId) || !/^\d{1,10}(\.\d{1,3})?$/.test(row.qty) || Number(row.qty) <= 0 || !priceOk) {
      invalid = true;
    } else {
      lines.push({ skuId: row.skuId, qty: Number(row.qty), ...(row.price === "" ? {} : { unitPrice: Number(row.price) }) });
    }
  }
  return { lines, invalid };
}

export async function createOrderAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const actor = await currentActor("outbound.manage");
  const values = formValues(formData);
  const parsed = parseForm(headerSchema, values);
  if (!parsed.ok) return parsed.state;

  const { lines, invalid } = parseLines(values);
  if (invalid) return formError(values, "orderLineInvalid", { lines: "invalidValue" });
  if (lines.length === 0) return formError(values, "orderNeedsLines", { lines: "required" });

  const { externalOrderId, shippingFee, allocate, ...header } = parsed.data;
  let created: { id: string; allocated: boolean };
  try {
    created = await createSalesOrder(actor, {
      ...header,
      externalOrderId: externalOrderId || `MAN-${randomBytes(4).toString("hex").toUpperCase()}`,
      shippingFee: shippingFee ?? 0,
      allocate,
      lines,
    });
  } catch (error) {
    return domainFormState(values, error);
  }
  revalidatePath(LIST);
  redirect(`${LIST}/${created.id}?notice=${created.allocated ? "orderCreatedReserved" : "orderCreated"}`);
}

// ── transitions (plain forms with a hidden id) ───────────────────────────────

async function transition(formData: FormData, run: (id: string) => Promise<string>): Promise<never> {
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/${id}`;
  let notice: string;
  try {
    notice = await run(id);
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  revalidatePath(page);
  redirect(`${page}?${notice}`);
}

/** Reserve stock for one order. The notice says how it went: all reserved, part reserved, or nothing available. */
export async function allocateOrderAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.manage");
  await transition(formData, async (id) => {
    const result = await allocateOrder(actor, id);
    if (result.allocated <= 0 && result.open > 0) return "notice=orderNothingReserved";
    if (result.open > 0) return `notice=orderPartlyReserved&n=${Math.ceil(result.open)}`;
    return "notice=orderReserved";
  });
}

export async function cancelOrderAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.manage");
  const reason = String(formData.get("reason") ?? "");
  await transition(formData, async (id) => {
    await cancelOrder(actor, id, reason);
    return "notice=orderCancelled";
  });
}

export async function closeOrderShortAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.manage");
  await transition(formData, async (id) => {
    await closeOrderShort(actor, id);
    return "notice=orderClosedShort";
  });
}

/** A wave of one order (the order must have reservations that are not yet in a pick task). */
export async function createOrderWaveAction(formData: FormData): Promise<void> {
  const actor = await currentActor("outbound.manage");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) redirect(LIST);
  const page = `${LIST}/${id}`;

  const [order, session] = await Promise.all([getDb().salesOrder.findUnique({ where: { id }, select: { warehouseId: true } }), getSession()]);
  if (!order || !session || !hasWarehouseAccess(session.user, order.warehouseId)) redirect(LIST);

  let waveId: string;
  try {
    waveId = (await createWave(actor, { warehouseId: order.warehouseId, strategy: "SINGLE_ORDER", orderIds: [id] })).id;
  } catch (error) {
    redirect(`${page}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath("/outbound/picking");
  redirect(`/outbound/picking/waves/${waveId}?notice=waveCreated`);
}

/** Try to reserve stock for every order that is still waiting, in the warehouses in view, most urgent first. */
export async function allocateWaitingOrdersAction(): Promise<void> {
  const actor = await currentActor("outbound.manage");
  const scope = await getWarehouseScope();

  let orders = 0;
  let fully = 0;
  try {
    for (const warehouseId of scope.ids) {
      const result = await allocateWaitingOrders(actor, warehouseId);
      orders += result.orders;
      fully += result.fullyAllocated;
    }
  } catch (error) {
    redirect(`${LIST}?${errorQuery(domainErrorCode(error))}`);
  }
  revalidatePath(LIST);
  redirect(orders === 0 ? `${LIST}?notice=noWaitingOrders` : `${LIST}?notice=ordersReserved&n=${fully}&skipped=${orders - fully}`);
}

// ── SKU search for the line editor ───────────────────────────────────────────

export interface OrderSkuSuggestion {
  id: string;
  code: string;
  name: string;
  /** List price in USD, an exact decimal string. */
  listPrice: string;
  /** Sellable units in the order's warehouse right now. */
  available: string;
}

export async function searchSkusForOrderAction(textToFind: string, warehouseId: string): Promise<OrderSkuSuggestion[]> {
  await currentActor("outbound.manage");
  const session = await getSession();
  const query = String(textToFind ?? "").trim().slice(0, 64);
  if (!session || query.length < 2 || !isUuid(warehouseId) || !hasWarehouseAccess(session.user, warehouseId)) return [];

  const db = getDb();
  const like = { contains: query, mode: "insensitive" as const };
  const skus = await db.sku.findMany({
    // Only SKUs of the warehouse's unit can be sold from it.
    where: { status: "ACTIVE", businessUnit: { warehouses: { some: { id: warehouseId } } }, OR: [{ code: like }, { name: like }, { barcodes: { some: { barcode: { contains: query } } } }] },
    orderBy: { code: "asc" },
    take: 8,
    select: { id: true, code: true, name: true, listPrice: true },
  });
  const stock = await db.stockBalance.groupBy({
    by: ["skuId"],
    where: { warehouseId, status: "AVAILABLE", skuId: { in: skus.map((s) => s.id) } },
    _sum: { qtyOnHand: true, qtyAllocated: true },
  });
  return skus.map((s) => {
    const sums = stock.find((r) => r.skuId === s.id)?._sum;
    const available = sums?.qtyOnHand ? sums.qtyOnHand.sub(sums.qtyAllocated ?? 0).toString() : "0";
    return { id: s.id, code: s.code, name: s.name, listPrice: s.listPrice.toFixed(2), available };
  });
}
