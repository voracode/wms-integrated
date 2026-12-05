import { randomUUID } from "node:crypto";

import type {
  Batch,
  Bin,
  GoodsReceipt,
  GoodsReceiptLine,
  OrderPriority,
  PurchaseOrderStatus,
  SalesOrder,
  SalesOrderLine,
  SerialNumber,
  Sku,
  StockAllocation,
  StockStatus,
  User,
  Zone,
} from "../../src/generated/prisma/client";
import { daysUntil } from "../../src/lib/datetime";

import {
  createRng,
  D,
  dateOnlyFromToday,
  daysAgo,
  hoursAgo,
  minutesAgo,
  nextNumber,
  randInt,
  type Db,
  type Decimal,
  type Tx,
} from "./context";
import { postMovement, valuationIssue, valuationReceive } from "./ledger";
import type { MasterRefs, WarehouseKey } from "./master-data";

// ════════════════════════════════════════════════════════════════════════════
//  Shared context
// ════════════════════════════════════════════════════════════════════════════

type GlKey = "inventory" | "grni" | "cogs" | "adjustment";

interface Ctx {
  tx: Tx;
  refs: MasterRefs;
  now: Date;
  rng: () => number;
  binsById: Map<string, Bin>;
  layout: Record<WarehouseKey, { bin: Bin; zone: Zone }[]>;
  pickFaces: Map<string, string>;
  storageBinBySku: Map<string, Bin>;
  usedBins: Set<string>;
  gl: Record<GlKey, { code: string; name: string }>;
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Seed reference missing: ${what}`);
  return value;
}

const sku = (ctx: Ctx, code: string): Sku => must(ctx.refs.skus.get(code), `SKU ${code}`);
const binAt = (ctx: Ctx, wh: WarehouseKey, code: string): Bin => must(ctx.refs.bins.get(`${wh}:${code}`), `bin ${wh}:${code}`);
const warehouseId = (ctx: Ctx, wh: WarehouseKey): string => ctx.refs.warehouses[wh].id;

const SIZE_RANK = { SMALL: 0, MEDIUM: 1, LARGE: 2, PALLET: 3 } as const;

/**
 * Stable "home" storage bin per SKU: its configured pick face if it has one,
 * otherwise the smallest unused bin that fits it in the right temperature zone.
 */
function storageBinFor(ctx: Ctx, wh: WarehouseKey, item: Sku): Bin {
  const cacheKey = `${wh}:${item.id}`;
  const cached = ctx.storageBinBySku.get(cacheKey);
  if (cached) return cached;

  const pickFaceId = ctx.pickFaces.get(cacheKey);
  let chosen = pickFaceId ? ctx.binsById.get(pickFaceId) : undefined;

  if (!chosen) {
    const pool = ctx.layout[wh]
      .filter(
        ({ bin, zone }) =>
          zone.type === "STORAGE" &&
          zone.temperatureClass === item.temperatureClass &&
          !bin.isPickFace &&
          !ctx.usedBins.has(bin.id) &&
          SIZE_RANK[bin.sizeClass] >= SIZE_RANK[item.sizeClass],
      )
      .sort((a, b) => SIZE_RANK[a.bin.sizeClass] - SIZE_RANK[b.bin.sizeClass] || a.bin.pickSequence - b.bin.pickSequence);
    chosen = pool[0]?.bin;
  }
  if (!chosen) throw new Error(`No storage bin available for ${item.code} in ${wh}`);

  ctx.usedBins.add(chosen.id);
  ctx.storageBinBySku.set(cacheKey, chosen);
  return chosen;
}

// ════════════════════════════════════════════════════════════════════════════
//  Inbound: purchase orders, goods receipts, QC, putaway
// ════════════════════════════════════════════════════════════════════════════

interface PurchaseLineSpec {
  sku: string;
  qty: number;
  /** Quantity actually received now (defaults to qty). */
  received?: number;
  damaged?: number;
  quarantined?: number;
  /** Override the computed shelf life remaining at seed time. */
  expiryInDays?: number;
}

interface PurchaseSpec {
  wh: WarehouseKey;
  supplier: string;
  mode: "RECEIVED" | "QC_PENDING" | "EXPECTED" | "DRAFT";
  orderedDaysAgo: number;
  receivedDaysAgo?: number;
  receivedHoursAgo?: number;
  expectedInDays?: number;
  lines: PurchaseLineSpec[];
}

const PO_STATUS: Record<PurchaseSpec["mode"], PurchaseOrderStatus> = {
  RECEIVED: "RECEIVED",
  QC_PENDING: "PARTIALLY_RECEIVED",
  EXPECTED: "EXPECTED",
  DRAFT: "DRAFT",
};

const yymmdd = (d: Date) => d.toISOString().slice(2, 10).replaceAll("-", "");

async function ensureBatch(
  ctx: Ctx,
  item: Sku,
  line: PurchaseLineSpec,
  supplierId: string,
  receivedAt: Date,
  receivedDaysAgo: number,
): Promise<Batch> {
  if (item.trackingType !== "BATCH") return must(ctx.refs.defaultBatches.get(item.id), `default batch ${item.code}`);

  const shelfLife = must(item.shelfLifeDays, `shelf life ${item.code}`);
  // Assume goods were produced ~20 days before they reached us.
  const remaining = line.expiryInDays ?? shelfLife - 20 - receivedDaysAgo;
  const expiryDate = dateOnlyFromToday(remaining, ctx.now);
  const manufactureDate = new Date(expiryDate.getTime() - shelfLife * 86_400_000);

  return ctx.tx.batch.create({
    data: {
      skuId: item.id,
      batchNo: `${item.code.split("-")[1]}-${yymmdd(receivedAt)}`,
      supplierId,
      supplierLotNo: `LOT${randInt(ctx.rng, 100000, 999999)}`,
      manufactureDate,
      expiryDate,
      receivedAt,
    },
  });
}

interface ReceiveParams {
  wh: WarehouseKey;
  grn: GoodsReceipt;
  item: Sku;
  batch: Batch;
  lineNo: number;
  poLineId: string;
  qtyExpected: Decimal;
  qty: number;
  damaged: number;
  quarantined: number;
  unitCost: Decimal;
  receivedAt: Date;
  /** false = goods are on the dock waiting for QC; true = QC and putaway done. */
  full: boolean;
}

async function receiveLine(ctx: Ctx, p: ReceiveParams): Promise<GoodsReceiptLine> {
  const { tx, refs } = ctx;
  const { operator1: operator, controller } = refs.users;
  const rcv = binAt(ctx, p.wh, "RCV-01");
  const isSerial = p.item.trackingType === "SERIAL";
  const passed = p.qty - p.damaged - p.quarantined;

  const qcStatus = !p.full
    ? "PENDING"
    : passed === p.qty
      ? "QC_PASSED"
      : passed === 0 && p.quarantined === 0
        ? "QC_DAMAGED"
        : passed === 0 && p.damaged === 0
          ? "QC_QUARANTINE"
          : "QC_MIXED";

  const line = await tx.goodsReceiptLine.create({
    data: {
      goodsReceiptId: p.grn.id,
      lineNo: p.lineNo,
      purchaseOrderLineId: p.poLineId,
      skuId: p.item.id,
      batchId: p.batch.id,
      qtyExpected: p.qtyExpected,
      qtyReceived: D(p.qty),
      qtyPassed: D(p.full ? passed : 0),
      qtyDamaged: D(p.full ? p.damaged : 0),
      qtyQuarantined: D(p.full ? p.quarantined : 0),
      unitCost: p.unitCost,
      qcStatus,
      qcNotes: p.full && (p.damaged || p.quarantined) ? "Crushed cartons found on pallet; rest passed visual and label checks." : null,
      qcById: p.full ? controller.id : null,
      qcAt: p.full ? new Date(p.receivedAt.getTime() + 45 * 60_000) : null,
    },
  });

  await valuationReceive(tx, {
    warehouseId: warehouseId(ctx, p.wh),
    skuId: p.item.id,
    method: p.item.costingMethod,
    batchId: p.batch.id,
    qty: p.qty,
    unitCost: p.unitCost,
    receivedAt: p.receivedAt,
    goodsReceiptLineId: line.id,
  });

  const base = {
    warehouseId: warehouseId(ctx, p.wh),
    skuId: p.item.id,
    batchId: p.batch.id,
    referenceType: "GOODS_RECEIPT" as const,
    referenceId: p.grn.id,
    referenceNo: p.grn.grnNumber,
  };

  // Serial-tracked goods move one unit at a time, each with its own ledger rows.
  const serials: SerialNumber[] = [];
  if (isSerial) {
    for (let i = 0; i < p.qty; i++) {
      const serialNo = p.item.code.startsWith("ELE-PHN")
        ? `35${String(randInt(ctx.rng, 0, 9_999_999_999_999)).padStart(13, "0")}`
        : `C20-${yymmdd(p.receivedAt)}-${String(i + 1).padStart(4, "0")}`;
      serials.push(
        await tx.serialNumber.create({
          data: {
            skuId: p.item.id,
            serialNo,
            batchId: p.batch.id,
            warehouseId: warehouseId(ctx, p.wh),
            binId: rcv.id,
            goodsReceiptLineId: line.id,
            receivedAt: p.receivedAt,
          },
        }),
      );
    }
  }

  // Targets are resolved lazily: Baucau has no damaged-goods bin, and a bucket
  // with zero quantity must not demand one.
  const bucketDefs: { status: StockStatus; qty: number; target: () => Bin }[] = [
    { status: "AVAILABLE", qty: passed, target: () => storageBinFor(ctx, p.wh, p.item) },
    { status: "DAMAGED", qty: p.damaged, target: () => binAt(ctx, p.wh, "DMG-01") },
    { status: "QUARANTINE", qty: p.quarantined, target: () => binAt(ctx, p.wh, "QRN-01") },
  ];
  const buckets: { status: StockStatus; qty: number; target: Bin }[] = p.full
    ? bucketDefs.filter((b) => b.qty > 0).map((b) => ({ status: b.status, qty: b.qty, target: b.target() }))
    : [];

  const units: (SerialNumber | undefined)[] = isSerial ? serials : [undefined];
  for (const unit of units) {
    const unitQty = isSerial ? 1 : p.qty;
    const common = { ...base, serialNumberId: unit?.id, performedById: operator.id };
    const at = (minutes: number) => new Date(p.receivedAt.getTime() + minutes * 60_000);

    await postMovement(tx, {
      ...common, binId: rcv.id, status: "PENDING_QC", qty: unitQty, type: "RECEIPT",
      unitCost: p.unitCost, correlationId: randomUUID(), occurredAt: p.receivedAt,
    });
    if (!p.full) continue;

    // QC: release the pending quantity into its verdict buckets.
    const qcCorrelation = randomUUID();
    await postMovement(tx, {
      ...common, performedById: controller.id, binId: rcv.id, status: "PENDING_QC", qty: -unitQty,
      type: "STATUS_CHANGE", correlationId: qcCorrelation, occurredAt: at(45),
    });
    for (const bucket of isSerial ? [{ status: "AVAILABLE" as const, qty: 1, target: buckets[0]!.target }] : buckets) {
      await postMovement(tx, {
        ...common, performedById: controller.id, binId: rcv.id, status: bucket.status, qty: bucket.qty,
        type: "STATUS_CHANGE", correlationId: qcCorrelation, occurredAt: at(45),
      });
      // Putaway: dock → storage / damaged / quarantine bin.
      const putawayCorrelation = randomUUID();
      await postMovement(tx, {
        ...common, binId: rcv.id, status: bucket.status, qty: -bucket.qty,
        type: "PUTAWAY", correlationId: putawayCorrelation, occurredAt: at(90),
      });
      await postMovement(tx, {
        ...common, binId: bucket.target.id, status: bucket.status, qty: bucket.qty,
        type: "PUTAWAY", correlationId: putawayCorrelation, occurredAt: at(90),
      });
    }
  }

  if (p.full) {
    for (const unit of serials) {
      await tx.serialNumber.update({ where: { id: unit.id }, data: { binId: buckets[0]!.target.id } });
    }
    for (const [i, bucket] of buckets.entries()) {
      await tx.putawayTask.create({
        data: {
          warehouseId: warehouseId(ctx, p.wh),
          goodsReceiptLineId: line.id,
          skuId: p.item.id,
          batchId: p.batch.id,
          qty: D(bucket.qty),
          stockStatus: bucket.status,
          status: "COMPLETED",
          fromBinId: rcv.id,
          suggestedBinId: bucket.target.id,
          // Reason codes (translated in the UI): see src/lib/inbound/putaway-engine.ts
          suggestionReason:
            bucket.status === "AVAILABLE"
              ? bucket.target.isPickFace
                ? "pick_face"
                : "best_fit"
              : bucket.status === "DAMAGED"
                ? "damaged_zone"
                : "quarantine_zone",
          actualBinId: bucket.target.id,
          assignedToId: (i % 2 === 0 ? operator : refs.users.operator2).id,
          startedAt: new Date(p.receivedAt.getTime() + 60 * 60_000),
          completedAt: new Date(p.receivedAt.getTime() + 90 * 60_000),
        },
      });
    }
  }
  return line;
}

async function createPurchase(ctx: Ctx, spec: PurchaseSpec): Promise<void> {
  const { tx, refs } = ctx;
  const supplier = must(refs.suppliers.get(spec.supplier), `supplier ${spec.supplier}`);
  const orderedAt = daysAgo(spec.orderedDaysAgo, ctx.now);

  const items = spec.lines.map((l) => ({ spec: l, item: sku(ctx, l.sku) }));
  const poNumber = await nextNumber(tx, "PO", spec.wh, orderedAt);
  const total = items.reduce((sum, { spec: l, item }) => sum.add(item.standardCost.mul(l.qty)), D(0));

  const po = await tx.purchaseOrder.create({
    data: {
      poNumber,
      supplierId: supplier.id,
      warehouseId: warehouseId(ctx, spec.wh),
      status: PO_STATUS[spec.mode],
      source: "ERP",
      externalId: `ERP-${poNumber}`,
      orderDate: dateOnlyFromToday(-spec.orderedDaysAgo, ctx.now),
      expectedDate: spec.expectedInDays !== undefined ? dateOnlyFromToday(spec.expectedInDays, ctx.now) : null,
      totalAmount: total.toDecimalPlaces(2),
      createdById: refs.users.manager.id,
      createdAt: orderedAt,
      lines: {
        create: items.map(({ spec: l, item }, i) => ({
          lineNo: i + 1,
          skuId: item.id,
          qtyOrdered: D(l.qty),
          unitCost: item.standardCost,
        })),
      },
    },
    include: { lines: { orderBy: { lineNo: "asc" } } },
  });

  if (spec.mode === "EXPECTED" || spec.mode === "DRAFT") return;

  const receivedAt =
    spec.receivedHoursAgo !== undefined
      ? hoursAgo(spec.receivedHoursAgo, ctx.now)
      : daysAgo(must(spec.receivedDaysAgo, "receivedDaysAgo"), ctx.now);
  const full = spec.mode === "RECEIVED";
  const receivedDaysAgo = Math.round((ctx.now.getTime() - receivedAt.getTime()) / 86_400_000);

  const grnNumber = await nextNumber(tx, "GRN", spec.wh, receivedAt);
  const grn = await tx.goodsReceipt.create({
    data: {
      grnNumber,
      warehouseId: warehouseId(ctx, spec.wh),
      purchaseOrderId: po.id,
      supplierId: supplier.id,
      status: full ? "COMPLETED" : "QC_PENDING",
      receivingBinId: binAt(ctx, spec.wh, "RCV-01").id,
      deliveryNoteNo: `DN-${randInt(ctx.rng, 10000, 99999)}`,
      carrierName: "Regional Freight Services",
      vehiclePlate: `TL-${randInt(ctx.rng, 1000, 9999)}-A`,
      dockDoor: "D1",
      receivedById: refs.users.operator1.id,
      receivedAt,
      completedAt: full ? new Date(receivedAt.getTime() + 2 * 3_600_000) : null,
      createdAt: receivedAt,
    },
  });

  const received: { item: Sku; batch: Batch; qty: number; unitCost: Decimal }[] = [];
  for (const [i, { spec: l, item }] of items.entries()) {
    const poLine = must(po.lines[i], `PO line ${i + 1}`);
    const qty = l.received ?? l.qty;
    const batch = await ensureBatch(ctx, item, l, supplier.id, receivedAt, receivedDaysAgo);
    await receiveLine(ctx, {
      wh: spec.wh,
      grn,
      item,
      batch,
      lineNo: i + 1,
      poLineId: poLine.id,
      qtyExpected: poLine.qtyOrdered,
      qty,
      damaged: l.damaged ?? 0,
      quarantined: l.quarantined ?? 0,
      unitCost: poLine.unitCost,
      receivedAt,
      full,
    });
    await tx.purchaseOrderLine.update({ where: { id: poLine.id }, data: { qtyReceived: D(qty) } });
    received.push({ item, batch, qty, unitCost: poLine.unitCost });
  }

  const receiptValue = received.reduce((sum, r) => sum.add(r.unitCost.mul(r.qty)), D(0)).toDecimalPlaces(2);

  // Transactional outbox: the GRN event is written with the business data.
  const outbox = await tx.outboxEvent.create({
    data: {
      aggregateType: "GoodsReceipt",
      aggregateId: grn.id,
      eventType: "grn.created",
      dedupeKey: `grn.created:${grn.id}`,
      warehouseId: grn.warehouseId,
      correlationId: poNumber,
      status: full ? "PUBLISHED" : "PENDING",
      publishedAt: full ? new Date(receivedAt.getTime() + 60_000) : null,
      createdAt: receivedAt,
      payload: {
        grnNumber,
        poNumber,
        warehouse: spec.wh,
        supplier: supplier.code,
        receivedAt: receivedAt.toISOString(),
        lines: received.map((r) => ({
          sku: r.item.code,
          batchNo: r.batch.batchNo,
          qtyReceived: r.qty,
          unitCost: r.unitCost.toString(),
        })),
      },
    },
  });

  if (full) {
    // GRNI accrual: stock is on the books before the supplier invoice arrives.
    const entryNumber = await nextNumber(tx, "JE", "GLOBAL", receivedAt);
    await tx.journalEntry.create({
      data: {
        entryNumber,
        type: "GRNI",
        status: "POSTED",
        warehouseId: grn.warehouseId,
        entryDate: dateOnlyFromToday(-receivedDaysAgo, ctx.now),
        referenceType: "GOODS_RECEIPT",
        referenceId: grn.id,
        referenceNo: grnNumber,
        totalAmount: receiptValue,
        description: `GRNI for ${grnNumber} (${poNumber})`,
        outboxEventId: outbox.id,
        postedAt: new Date(receivedAt.getTime() + 3_600_000),
        externalJournalId: `ACC-${entryNumber}`,
        createdAt: receivedAt,
        lines: {
          create: [
            { lineNo: 1, accountCode: ctx.gl.inventory.code, accountName: ctx.gl.inventory.name, debit: receiptValue, description: `Stock received ${grnNumber}` },
            { lineNo: 2, accountCode: ctx.gl.grni.code, accountName: ctx.gl.grni.name, credit: receiptValue, description: `Accrual ${poNumber}` },
          ],
        },
      },
    });
  }
}

// ════════════════════════════════════════════════════════════════════════════
//  Outbound: orders, FEFO/FIFO allocation, picking, packing, shipping
// ════════════════════════════════════════════════════════════════════════════

const CUSTOMERS = [
  { name: "Natália Fernandes", email: "natalia.f@mail.example", phone: "+670 7712 3401", line1: "Rua de Becora 12", city: "Dili", municipality: "Dili" },
  { name: "Domingos Freitas", email: "domingos.f@mail.example", phone: "+670 7712 3402", line1: "Avenida de Portugal 88", city: "Dili", municipality: "Dili" },
  { name: "Carla Mendonça", email: "carla.m@mail.example", phone: "+670 7712 3403", line1: "Rua Dr. Antonio Carvalho 5", city: "Dili", municipality: "Dili" },
  { name: "Abel Martins", email: "abel.m@mail.example", phone: "+670 7712 3404", line1: "Bairro Pite 21", city: "Dili", municipality: "Dili" },
  { name: "Teresa Viegas", email: "teresa.v@mail.example", phone: "+670 7712 3405", line1: "Rua de Balide 40", city: "Dili", municipality: "Dili" },
  { name: "Mini Mart Comoro", email: "orders@minimart.example", phone: "+670 7712 3406", line1: "Estrada de Comoro 3", city: "Dili", municipality: "Dili" },
  { name: "Francisco Pinto", email: "francisco.p@mail.example", phone: "+670 7712 3407", line1: "Rua de Lecidere 17", city: "Dili", municipality: "Dili" },
] as const;

interface OrderSpec {
  channel: string;
  placedMinutesAgo: number;
  priority?: OrderPriority;
  customer: number;
  lines: { sku: string; qty: number }[];
}

async function createOrder(ctx: Ctx, spec: OrderSpec): Promise<{ order: SalesOrder; lines: SalesOrderLine[] }> {
  const { tx, refs } = ctx;
  const channel = must(refs.channels.get(spec.channel), `channel ${spec.channel}`);
  const customer = must(CUSTOMERS[spec.customer], `customer ${spec.customer}`);
  const orderedAt = minutesAgo(spec.placedMinutesAgo, ctx.now);
  const orderNumber = await nextNumber(tx, "SO", "GLOBAL", orderedAt);

  const priced = spec.lines.map((l) => {
    const item = sku(ctx, l.sku);
    return { item, qty: l.qty, lineTotal: item.listPrice.mul(l.qty).toDecimalPlaces(2) };
  });
  const subtotal = priced.reduce((sum, l) => sum.add(l.lineTotal), D(0));
  const shippingFee = D(2.5);

  const order = await tx.salesOrder.create({
    data: {
      orderNumber,
      salesChannelId: channel.id,
      externalOrderId: `${spec.channel}-${randInt(ctx.rng, 100000, 999999)}`,
      warehouseId: refs.warehouses.DIL.id,
      status: "PENDING",
      priority: spec.priority ?? "NORMAL",
      orderedAt,
      slaDueAt: new Date(orderedAt.getTime() + channel.slaHours * 3_600_000),
      customerName: customer.name,
      customerEmail: customer.email,
      customerPhone: customer.phone,
      shipToName: customer.name,
      shipToPhone: customer.phone,
      shipToLine1: customer.line1,
      shipToCity: customer.city,
      shipToMunicipality: customer.municipality,
      shipToCountry: "TL",
      shippingMethod: "STANDARD",
      preferredCourierId: must(refs.couriers.get("DILI-EXP"), "courier DILI-EXP").id,
      subtotal,
      shippingFee,
      totalAmount: subtotal.add(shippingFee),
      createdAt: orderedAt,
      lines: {
        create: priced.map((l, i) => ({
          lineNo: i + 1,
          skuId: l.item.id,
          externalLineId: `L${i + 1}`,
          qtyOrdered: D(l.qty),
          unitPrice: l.item.listPrice,
          lineTotal: l.lineTotal,
        })),
      },
    },
    include: { lines: { orderBy: { lineNo: "asc" } } },
  });

  await tx.outboxEvent.create({
    data: {
      aggregateType: "SalesOrder",
      aggregateId: order.id,
      eventType: "order.received",
      dedupeKey: `order.received:${order.id}`,
      warehouseId: order.warehouseId,
      status: "PUBLISHED",
      publishedAt: orderedAt,
      createdAt: orderedAt,
      payload: { orderNumber, channel: spec.channel, externalOrderId: order.externalOrderId },
    },
  });
  return { order, lines: order.lines };
}

type AllocatedLine = { allocation: StockAllocation; bin: Bin; item: Sku; line: SalesOrderLine };

/**
 * Reserve stock for an order. FEFO SKUs take the earliest expiry first (skipping
 * batches below the SKU's minimum remaining shelf life); FIFO SKUs take the
 * oldest received lot. This is a miniature of the Phase 4 allocation engine.
 */
async function allocateOrder(
  ctx: Ctx,
  order: SalesOrder,
  lines: SalesOrderLine[],
  at: Date,
): Promise<AllocatedLine[]> {
  const { tx } = ctx;
  const result: AllocatedLine[] = [];
  let fullyAllocated = true;
  let anyAllocated = false;

  for (const line of lines) {
    const item = must(
      [...ctx.refs.skus.values()].find((s) => s.id === line.skuId),
      `sku ${line.skuId}`,
    );
    let needed = line.qtyOrdered;

    const balances = (
      await tx.stockBalance.findMany({
        where: { warehouseId: order.warehouseId, skuId: item.id, status: "AVAILABLE", qtyOnHand: { gt: 0 } },
        include: { batch: true, bin: { include: { zone: true } } },
      })
    )
      .filter((b) => b.bin.zone.type === "STORAGE" && b.qtyOnHand.gt(b.qtyAllocated))
      .filter(
        (b) =>
          !(item.minRemainingShelfLifeDays && b.batch.expiryDate) ||
          daysUntil(b.batch.expiryDate, ctx.now) >= item.minRemainingShelfLifeDays,
      )
      .sort((a, b) => {
        if (item.allocationStrategy === "FEFO") {
          const ea = a.batch.expiryDate?.getTime() ?? Number.POSITIVE_INFINITY;
          const eb = b.batch.expiryDate?.getTime() ?? Number.POSITIVE_INFINITY;
          if (ea !== eb) return ea - eb;
        }
        return a.batch.receivedAt.getTime() - b.batch.receivedAt.getTime() || a.bin.pickSequence - b.bin.pickSequence;
      });

    for (const balance of balances) {
      if (needed.lte(0)) break;
      const free = balance.qtyOnHand.sub(balance.qtyAllocated);
      const take = free.lt(needed) ? free : needed;

      const allocation = await tx.stockAllocation.create({
        data: {
          warehouseId: order.warehouseId,
          salesOrderLineId: line.id,
          skuId: item.id,
          batchId: balance.batchId,
          binId: balance.binId,
          qty: take,
          strategy: item.allocationStrategy,
          allocatedAt: at,
        },
      });
      await tx.stockBalance.update({
        where: { id: balance.id },
        data: { qtyAllocated: { increment: take }, version: { increment: 1 } },
      });

      if (item.trackingType === "SERIAL") {
        const units = await tx.serialNumber.findMany({
          where: { skuId: item.id, binId: balance.binId, batchId: balance.batchId, status: "IN_STOCK" },
          orderBy: { serialNo: "asc" },
          take: take.toNumber(),
        });
        for (const unit of units) {
          await tx.serialNumber.update({ where: { id: unit.id }, data: { status: "ALLOCATED", salesOrderLineId: line.id } });
        }
      }

      result.push({ allocation, bin: balance.bin, item, line });
      needed = needed.sub(take);
    }

    const allocated = line.qtyOrdered.sub(needed);
    anyAllocated ||= allocated.gt(0);
    fullyAllocated &&= needed.isZero();
    await tx.salesOrderLine.update({ where: { id: line.id }, data: { qtyAllocated: allocated } });
  }

  await tx.salesOrder.update({
    where: { id: order.id },
    data: {
      status: fullyAllocated ? "ALLOCATED" : anyAllocated ? "PARTIALLY_ALLOCATED" : "BACKORDER",
      allocatedAt: anyAllocated ? at : null,
    },
  });
  return result;
}

async function createWave(
  ctx: Ctx,
  status: "OPEN" | "RELEASED" | "COMPLETED",
  createdAt: Date,
  allocated: AllocatedLine[],
  order: SalesOrder,
): Promise<{ taskIds: string[] }> {
  const { tx, refs } = ctx;
  const waveNumber = await nextNumber(tx, "PW", "DIL", createdAt);
  const wave = await tx.pickWave.create({
    data: {
      waveNumber,
      warehouseId: order.warehouseId,
      strategy: "WAVE",
      status,
      releasedAt: status === "OPEN" ? null : new Date(createdAt.getTime() + 10 * 60_000),
      completedAt: status === "COMPLETED" ? new Date(createdAt.getTime() + 2 * 3_600_000) : null,
      createdById: refs.users.manager.id,
      createdAt,
    },
  });

  // Route optimisation: visit bins in walking order.
  const ordered = [...allocated].sort((a, b) => a.bin.pickSequence - b.bin.pickSequence);
  const taskIds: string[] = [];
  for (const [i, entry] of ordered.entries()) {
    const task = await tx.pickTask.create({
      data: {
        taskNumber: await nextNumber(tx, "PT", "DIL", createdAt),
        warehouseId: order.warehouseId,
        waveId: wave.id,
        salesOrderId: order.id,
        salesOrderLineId: entry.line.id,
        allocationId: entry.allocation.id,
        skuId: entry.item.id,
        batchId: entry.allocation.batchId,
        binId: entry.bin.id,
        qtyToPick: entry.allocation.qty,
        routeSequence: i + 1,
        createdAt,
      },
    });
    taskIds.push(task.id);
  }
  return { taskIds };
}

/** Picker confirms the task: stock moves bin → outbound staging, allocation is consumed. */
async function completePickTask(
  ctx: Ctx,
  taskId: string,
  operator: User,
  startedAt: Date,
): Promise<void> {
  const { tx } = ctx;
  const task = await tx.pickTask.findUniqueOrThrow({ where: { id: taskId }, include: { sku: true, salesOrder: true } });
  const staging = binAt(ctx, "DIL", "STG-01");
  const isSerial = task.sku.trackingType === "SERIAL";
  const completedAt = new Date(startedAt.getTime() + 4 * 60_000);

  const serials = isSerial
    ? await tx.serialNumber.findMany({
        where: { salesOrderLineId: task.salesOrderLineId, status: "ALLOCATED", binId: task.binId },
        orderBy: { serialNo: "asc" },
      })
    : [];

  const base = {
    warehouseId: task.warehouseId,
    skuId: task.skuId,
    batchId: task.batchId,
    referenceType: "PICK_TASK" as const,
    referenceId: task.id,
    referenceNo: task.taskNumber,
    performedById: operator.id,
    occurredAt: completedAt,
  };

  for (const unit of isSerial ? serials : [undefined]) {
    const qty = isSerial ? 1 : task.qtyToPick;
    const correlationId = randomUUID();
    await postMovement(tx, {
      ...base, binId: task.binId, status: "AVAILABLE", qty: D(qty).neg(), type: "PICK",
      consumeAllocated: true, correlationId, serialNumberId: unit?.id,
    });
    await postMovement(tx, {
      ...base, binId: staging.id, status: "AVAILABLE", qty, type: "PICK", correlationId, serialNumberId: unit?.id,
    });
    if (unit) await tx.serialNumber.update({ where: { id: unit.id }, data: { binId: staging.id } });
  }

  await tx.pickTask.update({
    where: { id: task.id },
    data: {
      status: "COMPLETED",
      qtyPicked: task.qtyToPick,
      scanVerified: true,
      assignedToId: operator.id,
      assignedAt: new Date(startedAt.getTime() - 60_000),
      startedAt,
      completedAt,
    },
  });
  if (task.allocationId) {
    await tx.stockAllocation.update({ where: { id: task.allocationId }, data: { status: "PICKED" } });
  }
  await tx.salesOrderLine.update({ where: { id: task.salesOrderLineId }, data: { qtyPicked: { increment: task.qtyToPick } } });
}

// ════════════════════════════════════════════════════════════════════════════
//  Scenario orchestration
// ════════════════════════════════════════════════════════════════════════════

async function seedPurchasing(ctx: Ctx): Promise<void> {
  const purchases: PurchaseSpec[] = [
    // ── Dili: historic, fully received, QC'd and put away ──
    { wh: "DIL", supplier: "SUP-AQUA", mode: "RECEIVED", orderedDaysAgo: 34, receivedDaysAgo: 30,
      lines: [{ sku: "BEV-WTR-600", qty: 1200 }, { sku: "BEV-JUC-1L", qty: 400, damaged: 4, quarantined: 2 }] },
    { wh: "DIL", supplier: "SUP-AQUA", mode: "RECEIVED", orderedDaysAgo: 12, receivedDaysAgo: 9,
      lines: [{ sku: "BEV-WTR-600", qty: 600 }, { sku: "BEV-JUC-1L", qty: 300 }] },
    { wh: "DIL", supplier: "SUP-KAFE", mode: "RECEIVED", orderedDaysAgo: 28, receivedDaysAgo: 25,
      lines: [{ sku: "BEV-COF-250", qty: 220 }] },
    { wh: "DIL", supplier: "SUP-STPL", mode: "RECEIVED", orderedDaysAgo: 26, receivedDaysAgo: 22,
      lines: [{ sku: "GRO-RIC-25", qty: 120 }, { sku: "GRO-NDL-70", qty: 3000 }, { sku: "GRO-OIL-1L", qty: 360 }, { sku: "GRO-SUG-1K", qty: 600 }] },
    { wh: "DIL", supplier: "SUP-COLD", mode: "RECEIVED", orderedDaysAgo: 10, receivedDaysAgo: 8,
      lines: [
        { sku: "DAI-MLK-1L", qty: 200, expiryInDays: 6 }, // near expiry → FEFO and alert demos
        { sku: "DAI-YOG-150", qty: 300, expiryInDays: 9 },
        { sku: "FRO-CHK-1K", qty: 150 },
        { sku: "FRO-TUN-500", qty: 40 },
      ] },
    { wh: "DIL", supplier: "SUP-COLD", mode: "RECEIVED", orderedDaysAgo: 4, receivedDaysAgo: 2,
      lines: [{ sku: "DAI-MLK-1L", qty: 240, expiryInDays: 12 }, { sku: "DAI-YOG-150", qty: 240, expiryInDays: 19 }] },
    { wh: "DIL", supplier: "SUP-HOME", mode: "RECEIVED", orderedDaysAgo: 25, receivedDaysAgo: 20,
      lines: [{ sku: "HOU-DET-2K", qty: 90 }, { sku: "HOU-SOA-100", qty: 800 }, { sku: "HOU-TPR-12", qty: 100 }, { sku: "PCA-SHA-200", qty: 300 }, { sku: "PCA-TPA-100", qty: 500 }] },
    { wh: "DIL", supplier: "SUP-PHAR", mode: "RECEIVED", orderedDaysAgo: 25, receivedDaysAgo: 20,
      lines: [{ sku: "PHA-PAR-500", qty: 600 }, { sku: "PHA-ORS-SAC", qty: 1500 }] },
    { wh: "DIL", supplier: "SUP-TECH", mode: "RECEIVED", orderedDaysAgo: 30, receivedDaysAgo: 24,
      lines: [{ sku: "ELE-LED-9W", qty: 700 }, { sku: "ELE-CHG-C20", qty: 7 }, { sku: "ELE-PHN-A15", qty: 4 }, { sku: "ELE-SOL-LAN", qty: 50 }] },
    // ── Dili: in flight ──
    { wh: "DIL", supplier: "SUP-AQUA", mode: "QC_PENDING", orderedDaysAgo: 3, receivedHoursAgo: 6,
      lines: [{ sku: "BEV-WTR-600", qty: 2400, received: 1200 }] },
    { wh: "DIL", supplier: "SUP-STPL", mode: "EXPECTED", orderedDaysAgo: 2, expectedInDays: 2,
      lines: [{ sku: "GRO-RIC-25", qty: 200 }, { sku: "GRO-NDL-70", qty: 4000 }, { sku: "GRO-SUG-1K", qty: 800 }] },
    { wh: "DIL", supplier: "SUP-KAFE", mode: "EXPECTED", orderedDaysAgo: 1, expectedInDays: 1,
      lines: [{ sku: "BEV-COF-250", qty: 300 }] },
    { wh: "DIL", supplier: "SUP-TECH", mode: "DRAFT", orderedDaysAgo: 0, expectedInDays: 25,
      lines: [{ sku: "ELE-PHN-A15", qty: 20 }, { sku: "ELE-CHG-C20", qty: 40 }] },
    // ── Baucau regional hub ──
    { wh: "BCU", supplier: "SUP-STPL", mode: "RECEIVED", orderedDaysAgo: 16, receivedDaysAgo: 12,
      lines: [{ sku: "GRO-RIC-25", qty: 40 }, { sku: "GRO-NDL-70", qty: 1200 }, { sku: "GRO-OIL-1L", qty: 120 }, { sku: "GRO-SUG-1K", qty: 200 }] },
    { wh: "BCU", supplier: "SUP-AQUA", mode: "RECEIVED", orderedDaysAgo: 14, receivedDaysAgo: 11,
      lines: [{ sku: "BEV-WTR-600", qty: 600 }, { sku: "BEV-JUC-1L", qty: 120 }] },
    { wh: "BCU", supplier: "SUP-TECH", mode: "RECEIVED", orderedDaysAgo: 22, receivedDaysAgo: 15,
      lines: [{ sku: "ELE-LED-9W", qty: 200 }, { sku: "ELE-SOL-LAN", qty: 20 }] },
  ];

  for (const spec of purchases) await createPurchase(ctx, spec);
}

async function seedOutbound(ctx: Ctx): Promise<{ shippedOrder: SalesOrder; shippedLines: SalesOrderLine[] }> {
  const { tx, refs, now } = ctx;
  const { operator1, operator2 } = refs.users;

  // 1–3: fresh orders waiting in the queue, one in each SLA state.
  await createOrder(ctx, { channel: "WEB-TL", placedMinutesAgo: 40, customer: 0,
    lines: [{ sku: "HOU-SOA-100", qty: 6 }, { sku: "BEV-COF-250", qty: 2 }] });
  await createOrder(ctx, { channel: "MKT-TL", placedMinutesAgo: 22 * 60, priority: "HIGH", customer: 1,
    lines: [{ sku: "FRO-CHK-1K", qty: 4 }, { sku: "DAI-MLK-1L", qty: 6 }] }); // due in ~2h → AT_RISK
  await createOrder(ctx, { channel: "MKT-TL", placedMinutesAgo: 30 * 60, priority: "URGENT", customer: 2,
    lines: [{ sku: "ELE-LED-9W", qty: 10 }, { sku: "ELE-SOL-LAN", qty: 2 }] }); // overdue → BREACHED

  // 4: a bulk smartphone order takes every phone in stock (PARTIALLY_ALLOCATED);
  //    the next order finds nothing left to reserve (BACKORDER).
  const bulk = await createOrder(ctx, { channel: "B2B-TL", placedMinutesAgo: 6 * 60, customer: 5,
    lines: [{ sku: "ELE-PHN-A15", qty: 40 }] });
  await allocateOrder(ctx, bulk.order, bulk.lines, minutesAgo(350, now));
  const backorder = await createOrder(ctx, { channel: "WEB-TL", placedMinutesAgo: 5 * 60, customer: 0,
    lines: [{ sku: "ELE-PHN-A15", qty: 1 }] });
  await allocateOrder(ctx, backorder.order, backorder.lines, minutesAgo(290, now));

  // 5: allocated (FEFO), picking wave still OPEN.
  const allocatedOrder = await createOrder(ctx, { channel: "WEB-TL", placedMinutesAgo: 3 * 60, customer: 3,
    lines: [{ sku: "BEV-WTR-600", qty: 48 }, { sku: "BEV-JUC-1L", qty: 12 }, { sku: "GRO-NDL-70", qty: 40 }] });
  const allocatedA = await allocateOrder(ctx, allocatedOrder.order, allocatedOrder.lines, minutesAgo(170, now));
  await createWave(ctx, "OPEN", minutesAgo(165, now), allocatedA, allocatedOrder.order);

  // 6: picking in progress — one task done, one running, one assigned.
  const pickingOrder = await createOrder(ctx, { channel: "MKT-TL", placedMinutesAgo: 2 * 60, customer: 4,
    lines: [{ sku: "DAI-YOG-150", qty: 24 }, { sku: "HOU-DET-2K", qty: 3 }, { sku: "GRO-SUG-1K", qty: 10 }] });
  const pickingA = await allocateOrder(ctx, pickingOrder.order, pickingOrder.lines, minutesAgo(110, now));
  const { taskIds } = await createWave(ctx, "RELEASED", minutesAgo(100, now), pickingA, pickingOrder.order);
  await completePickTask(ctx, must(taskIds[0], "pick task 1"), operator2, minutesAgo(40, now));
  await tx.pickTask.update({
    where: { id: must(taskIds[1], "pick task 2") },
    data: { status: "IN_PROGRESS", assignedToId: operator2.id, assignedAt: minutesAgo(41, now), startedAt: minutesAgo(5, now) },
  });
  await tx.pickTask.update({
    where: { id: must(taskIds[2], "pick task 3") },
    data: { status: "ASSIGNED", assignedToId: operator2.id, assignedAt: minutesAgo(41, now) },
  });
  await tx.salesOrder.update({ where: { id: pickingOrder.order.id }, data: { status: "PICKING" } });

  // 7: complete lifecycle — pick, pack, manifest, hand over, in transit.
  const placed = daysAgo(3, now);
  const shipped = await createOrder(ctx, { channel: "MKT-TL", placedMinutesAgo: 3 * 24 * 60, customer: 6,
    lines: [{ sku: "HOU-SOA-100", qty: 6 }, { sku: "BEV-COF-250", qty: 2 }, { sku: "ELE-CHG-C20", qty: 1 }] });
  const shippedA = await allocateOrder(ctx, shipped.order, shipped.lines, new Date(placed.getTime() + 20 * 60_000));
  const shippedWave = await createWave(ctx, "COMPLETED", new Date(placed.getTime() + 60 * 60_000), shippedA, shipped.order);
  for (const [i, id] of shippedWave.taskIds.entries()) {
    await completePickTask(ctx, id, operator1, new Date(placed.getTime() + (80 + i * 6) * 60_000));
  }
  await shipOrder(ctx, shipped.order, shipped.lines, new Date(placed.getTime() + 26 * 3_600_000));

  const shippedOrder = await tx.salesOrder.findUniqueOrThrow({ where: { id: shipped.order.id } });
  const shippedLines = await tx.salesOrderLine.findMany({ where: { salesOrderId: shipped.order.id }, orderBy: { lineNo: "asc" } });
  return { shippedOrder, shippedLines };
}

/** Pack → label → manifest → courier handover → ship stock out (COGS journal + outbox). */
async function shipOrder(ctx: Ctx, order: SalesOrder, lines: SalesOrderLine[], shippedAt: Date): Promise<void> {
  const { tx, refs } = ctx;
  const { operator1 } = refs.users;
  const staging = binAt(ctx, "DIL", "STG-01");
  const courier = must(refs.couriers.get("DILI-EXP"), "courier");
  const packedAt = new Date(shippedAt.getTime() - 20 * 3_600_000);

  const picked = await tx.salesOrderLine.findMany({ where: { salesOrderId: order.id }, include: { sku: true }, orderBy: { lineNo: "asc" } });
  const weight = picked.reduce((sum, l) => sum.add((l.sku.weightKg ?? D(0)).mul(l.qtyPicked)), D(0));

  const shipment = await tx.shipment.create({
    data: {
      shipmentNumber: await nextNumber(tx, "SH", "DIL", packedAt),
      warehouseId: order.warehouseId,
      salesOrderId: order.id,
      courierId: courier.id,
      status: "IN_TRANSIT",
      awbNumber: `DEX${randInt(ctx.rng, 100000000, 999999999)}`,
      serviceLevel: "STANDARD",
      weightKg: weight.toDecimalPlaces(3),
      shippingCost: D(2.1),
      labelUrl: "/labels/demo-awb.pdf",
      tmsBookingRef: `BK-${randInt(ctx.rng, 10000, 99999)}`,
      pickupScheduledAt: shippedAt,
      handedOverAt: shippedAt,
      shippedAt,
      createdAt: packedAt,
    },
  });

  const pkg = await tx.package.create({
    data: {
      packageNumber: await nextNumber(tx, "PK", "DIL", packedAt),
      warehouseId: order.warehouseId,
      salesOrderId: order.id,
      shipmentId: shipment.id,
      status: "SHIPPED",
      weightKg: weight.toDecimalPlaces(3),
      lengthCm: D(30), widthCm: D(25), heightCm: D(15),
      scanVerified: true,
      packedById: operator1.id,
      packedAt,
      createdAt: packedAt,
    },
  });

  let cogs = D(0);
  for (const line of picked) {
    const allocations = await tx.stockAllocation.findMany({ where: { salesOrderLineId: line.id } });
    const serials = await tx.serialNumber.findMany({ where: { salesOrderLineId: line.id } });

    await tx.packageItem.create({
      data: {
        packageId: pkg.id,
        salesOrderLineId: line.id,
        skuId: line.skuId,
        batchId: allocations[0]?.batchId ?? null,
        serialNumberId: serials[0]?.id ?? null,
        qty: line.qtyPicked,
        scannedAt: packedAt,
      },
    });

    // Ship: stock leaves the building from outbound staging.
    for (const allocation of allocations) {
      const isSerial = line.sku.trackingType === "SERIAL";
      const units = isSerial ? serials : [undefined];
      for (const unit of units) {
        const qty = isSerial ? D(1) : allocation.qty;
        const unitCost = await valuationIssue(tx, {
          warehouseId: order.warehouseId, skuId: line.skuId, method: line.sku.costingMethod, qty,
        });
        cogs = cogs.add(unitCost.mul(qty));
        await postMovement(tx, {
          warehouseId: order.warehouseId, binId: staging.id, skuId: line.skuId, batchId: allocation.batchId,
          status: "AVAILABLE", qty: qty.neg(), type: "SHIP", referenceType: "SHIPMENT",
          referenceId: shipment.id, referenceNo: shipment.shipmentNumber, performedById: operator1.id,
          serialNumberId: unit?.id, unitCost, occurredAt: shippedAt,
        });
        if (unit) {
          await tx.serialNumber.update({
            where: { id: unit.id },
            data: { status: "SHIPPED", shippedAt, shipmentId: shipment.id, binId: null, warehouseId: null },
          });
        }
      }
    }
    await tx.salesOrderLine.update({
      where: { id: line.id },
      data: { qtyPacked: line.qtyPicked, qtyShipped: line.qtyPicked },
    });
  }

  const manifest = await tx.dispatchManifest.create({
    data: {
      manifestNumber: await nextNumber(tx, "MF", "DIL", shippedAt),
      warehouseId: order.warehouseId,
      courierId: courier.id,
      status: "HANDED_OVER",
      driverName: "Eduardo Gomes",
      vehiclePlate: "TL-4821-B",
      receivedByName: "Eduardo Gomes (Dili Express)",
      closedAt: new Date(shippedAt.getTime() - 15 * 60_000),
      handedOverAt: shippedAt,
      createdById: operator1.id,
      handedOverById: operator1.id,
      createdAt: new Date(shippedAt.getTime() - 60 * 60_000),
    },
  });
  await tx.shipment.update({ where: { id: shipment.id }, data: { manifestId: manifest.id } });

  const track = (status: string, description: string, location: string, at: Date, n: number) => ({
    shipmentId: shipment.id, externalEventId: `EVT-${n}`, status, description, location, occurredAt: at, source: "TMS",
  });
  await tx.shipmentTrackingEvent.createMany({
    data: [
      track("LABEL_CREATED", "Shipping label created", "Dili DC", packedAt, 1),
      track("HANDED_OVER", "Handed over to courier", "Dili DC", shippedAt, 2),
      track("IN_TRANSIT", "Arrived at sorting hub", "Dili Hub", new Date(shippedAt.getTime() + 5 * 3_600_000), 3),
    ],
  });

  await tx.salesOrder.update({ where: { id: order.id }, data: { status: "SHIPPED", shippedAt } });

  const shippedEvent = await tx.outboxEvent.create({
    data: {
      aggregateType: "SalesOrder",
      aggregateId: order.id,
      eventType: "order.shipped",
      dedupeKey: `order.shipped:${order.id}`,
      warehouseId: order.warehouseId,
      correlationId: order.orderNumber,
      createdAt: shippedAt,
      payload: {
        orderNumber: order.orderNumber,
        externalOrderId: order.externalOrderId,
        awbNumber: shipment.awbNumber,
        courier: courier.code,
        shippedAt: shippedAt.toISOString(),
      },
    },
  });

  const cogsTotal = cogs.toDecimalPlaces(2);
  const entryNumber = await nextNumber(tx, "JE", "GLOBAL", shippedAt);
  await tx.journalEntry.create({
    data: {
      entryNumber,
      type: "COGS",
      status: "PENDING",
      warehouseId: order.warehouseId,
      entryDate: new Date(Date.UTC(shippedAt.getUTCFullYear(), shippedAt.getUTCMonth(), shippedAt.getUTCDate())),
      referenceType: "SHIPMENT",
      referenceId: shipment.id,
      referenceNo: shipment.shipmentNumber,
      totalAmount: cogsTotal,
      description: `COGS for ${order.orderNumber}`,
      outboxEventId: shippedEvent.id,
      createdAt: shippedAt,
      lines: {
        create: [
          { lineNo: 1, accountCode: ctx.gl.cogs.code, accountName: ctx.gl.cogs.name, debit: cogsTotal, description: `Cost of ${order.orderNumber}` },
          { lineNo: 2, accountCode: ctx.gl.inventory.code, accountName: ctx.gl.inventory.name, credit: cogsTotal, description: `Stock out ${shipment.shipmentNumber}` },
        ],
      },
    },
  });
}

async function seedRma(ctx: Ctx, order: SalesOrder, lines: SalesOrderLine[]): Promise<void> {
  const { tx, refs } = ctx;
  const chargerLine = must(lines.find((l) => l.skuId === sku(ctx, "ELE-CHG-C20").id), "charger line");
  const serial = await tx.serialNumber.findFirstOrThrow({ where: { salesOrderLineId: chargerLine.id } });
  const requestedAt = hoursAgo(5, ctx.now);

  await tx.rma.create({
    data: {
      rmaNumber: await nextNumber(tx, "RMA", "DIL", requestedAt),
      warehouseId: order.warehouseId,
      salesOrderId: order.id,
      status: "RMA_PENDING",
      reason: "DEFECTIVE",
      customerName: order.customerName,
      customerEmail: order.customerEmail,
      customerPhone: order.customerPhone,
      externalRef: `RET-${randInt(ctx.rng, 10000, 99999)}`,
      requestedAt,
      createdById: refs.users.manager.id,
      createdAt: requestedAt,
      lines: {
        create: [{
          lineNo: 1,
          salesOrderLineId: chargerLine.id,
          skuId: chargerLine.skuId,
          serialNumberId: serial.id,
          batchId: refs.defaultBatches.get(chargerLine.skuId)?.id ?? null,
          qtyRequested: D(1),
        }],
      },
    },
  });
}

async function seedStockCount(ctx: Ctx): Promise<void> {
  const { tx, refs, now } = ctx;
  const balances = (
    await tx.stockBalance.findMany({
      where: { warehouseId: refs.warehouses.DIL.id, status: "AVAILABLE", qtyOnHand: { gt: 0 }, bin: { aisle: "A" } },
      include: { bin: true },
    })
  )
    .sort((a, b) => a.bin.pickSequence - b.bin.pickSequence)
    .slice(0, 6);

  const snapshotAt = hoursAgo(5, now);
  const count = await tx.stockCount.create({
    data: {
      countNumber: await nextNumber(tx, "SC", "DIL", snapshotAt),
      warehouseId: refs.warehouses.DIL.id,
      type: "CYCLE",
      status: "PENDING_APPROVAL",
      isBlind: true,
      scheduledFor: dateOnlyFromToday(0, now),
      snapshotAt,
      startedAt: hoursAgo(4, now),
      submittedAt: hoursAgo(1, now),
      notes: "Weekly cycle count — aisle A pick faces",
      createdById: refs.users.controller.id,
      createdAt: snapshotAt,
    },
  });

  // Two of the six lines disagree with the system: one short, one over.
  const deltas = new Map<number, number>([[1, -3], [4, 2]]);
  for (const [i, balance] of balances.entries()) {
    const delta = deltas.get(i) ?? 0;
    const counted = balance.qtyOnHand.add(delta);
    const valuation = await tx.inventoryValuation.findUnique({
      where: { warehouseId_skuId: { warehouseId: balance.warehouseId, skuId: balance.skuId } },
    });
    await tx.stockCountLine.create({
      data: {
        stockCountId: count.id,
        binId: balance.binId,
        skuId: balance.skuId,
        batchId: balance.batchId,
        // Variances were recounted by a second person before submission.
        status: delta === 0 ? "COUNTED" : "VERIFIED",
        snapshotQty: balance.qtyOnHand,
        countedQty: counted,
        countedAt: hoursAgo(3, now),
        varianceQty: D(delta),
        varianceValue: (valuation?.avgUnitCost ?? D(0)).mul(delta).toDecimalPlaces(2),
        recountCount: delta === 0 ? 0 : 1,
        countedById: refs.users.operator1.id,
      },
    });
  }
}

async function seedTransferAndReplenishment(ctx: Ctx): Promise<void> {
  const { tx, refs, now } = ctx;
  const water = sku(ctx, "BEV-WTR-600");
  const noodles = sku(ctx, "GRO-NDL-70");

  // Inter-warehouse transfer waiting for a manager's approval (no stock moved yet).
  const requestedAt = hoursAgo(26, now);
  const pickBatch = async (item: Sku) => {
    const balance = await tx.stockBalance.findFirstOrThrow({
      where: { warehouseId: refs.warehouses.DIL.id, skuId: item.id, status: "AVAILABLE", qtyOnHand: { gt: 0 } },
      include: { batch: true, bin: true },
      orderBy: { batch: { expiryDate: "asc" } },
    });
    return balance;
  };
  const [waterBalance, noodleBalance] = [await pickBatch(water), await pickBatch(noodles)];
  await tx.stockTransfer.create({
    data: {
      transferNumber: await nextNumber(tx, "TR", "DIL", requestedAt),
      fromWarehouseId: refs.warehouses.DIL.id,
      toWarehouseId: refs.warehouses.BCU.id,
      status: "REQUESTED",
      requestedAt,
      notes: "Top-up for Baucau market-day demand",
      createdById: refs.users.controller.id,
      createdAt: requestedAt,
      lines: {
        create: [
          { lineNo: 1, skuId: water.id, batchId: waterBalance.batchId, fromBinId: waterBalance.binId, qtyRequested: D(200) },
          { lineNo: 2, skuId: noodles.id, batchId: noodleBalance.batchId, fromBinId: noodleBalance.binId, qtyRequested: D(300) },
        ],
      },
    },
  });

  // Auto-replenishment: inventory position (available + on order) at or below the
  // reorder point drafts a requisition, grouped by preferred supplier.
  const settings = await tx.skuWarehouseSetting.findMany({
    where: { warehouseId: refs.warehouses.DIL.id, isStocked: true },
    include: { sku: { include: { suppliers: { where: { isPreferred: true } } } } },
  });
  const grouped = new Map<string, { supplierId: string; lines: { skuId: string; available: Decimal; onOrder: Decimal; rop: Decimal; qty: Decimal; cost: Decimal }[] }>();

  for (const setting of settings) {
    const stock = await tx.stockBalance.aggregate({
      where: { warehouseId: setting.warehouseId, skuId: setting.skuId, status: "AVAILABLE" },
      _sum: { qtyOnHand: true, qtyAllocated: true },
    });
    const available = (stock._sum.qtyOnHand ?? D(0)).sub(stock._sum.qtyAllocated ?? D(0));
    const open = await tx.purchaseOrderLine.findMany({
      where: { skuId: setting.skuId, purchaseOrder: { warehouseId: setting.warehouseId, status: { in: ["EXPECTED", "PARTIALLY_RECEIVED"] } } },
    });
    const onOrder = open.reduce((sum, l) => sum.add(l.qtyOrdered.sub(l.qtyReceived).sub(l.qtyCancelled)), D(0));

    if (available.add(onOrder).gt(setting.reorderPoint)) continue;
    const link = setting.sku.suppliers[0];
    if (!link) continue;
    const bucket = grouped.get(link.supplierId) ?? { supplierId: link.supplierId, lines: [] };
    bucket.lines.push({ skuId: setting.skuId, available, onOrder, rop: setting.reorderPoint, qty: setting.reorderQty, cost: link.unitCost });
    grouped.set(link.supplierId, bucket);
  }

  for (const group of grouped.values()) {
    await tx.purchaseRequisition.create({
      data: {
        prNumber: await nextNumber(tx, "PR", "DIL", now),
        warehouseId: refs.warehouses.DIL.id,
        supplierId: group.supplierId,
        status: "DRAFT",
        trigger: "REORDER_POINT",
        neededBy: dateOnlyFromToday(14, now),
        notes: "Auto-drafted: stock reached the reorder point",
        lines: {
          create: group.lines.map((l, i) => ({
            lineNo: i + 1,
            skuId: l.skuId,
            qtyAvailable: l.available,
            qtyOnOrder: l.onOrder,
            reorderPoint: l.rop,
            qtySuggested: l.qty,
            estimatedUnitCost: l.cost,
          })),
        },
      },
    });
  }
}

async function seedLaborHistory(ctx: Ctx): Promise<void> {
  const { tx, refs, now, rng } = ctx;
  const rows = [] as {
    userId: string; warehouseId: string; activity: "PICKING" | "PACKING"; startedAt: Date; endedAt: Date;
    durationSeconds: number; units: number; errors: number;
  }[];

  // A week of shift history so the labor KPI screens have something to chart.
  for (let day = 1; day <= 7; day++) {
    for (const [user, skill] of [[refs.users.operator1, 1.0], [refs.users.operator2, 0.85]] as const) {
      for (const activity of ["PICKING", "PACKING"] as const) {
        const startedAt = new Date(daysAgo(day, now).getTime() - randInt(rng, 0, 3) * 3_600_000);
        const durationSeconds = randInt(rng, 2400, 4800);
        const perHour = activity === "PICKING" ? 55 : 35;
        const units = Math.round((durationSeconds / 3600) * perHour * skill * (0.85 + rng() * 0.3));
        rows.push({
          userId: user.id,
          warehouseId: refs.warehouses.DIL.id,
          activity,
          startedAt,
          endedAt: new Date(startedAt.getTime() + durationSeconds * 1000),
          durationSeconds,
          units,
          errors: rng() < (user === refs.users.operator2 ? 0.35 : 0.12) ? 1 : 0,
        });
      }
    }
  }
  await tx.laborLog.createMany({ data: rows.map((r) => ({ ...r, units: D(r.units) })) });
}

// ════════════════════════════════════════════════════════════════════════════
//  Entry point
// ════════════════════════════════════════════════════════════════════════════

export async function seedDemoData(db: Db, refs: MasterRefs): Promise<{ skipped: boolean }> {
  if ((await db.purchaseOrder.count()) > 0) return { skipped: true };

  await db.$transaction(
    async (tx) => {
      const glRows = await tx.systemSetting.findMany({ where: { key: { startsWith: "finance.gl." } } });
      const gl = (suffix: string) =>
        must(glRows.find((r) => r.key === `finance.gl.${suffix}`)?.value as { code: string; name: string } | undefined, `GL ${suffix}`);

      const bins = [...refs.bins.values()];
      const zones = new Map([...refs.zones.values()].map((z) => [z.id, z]));
      const layout: Ctx["layout"] = { DIL: [], BCU: [] };
      for (const bin of bins) {
        const key = bin.warehouseId === refs.warehouses.DIL.id ? "DIL" : "BCU";
        layout[key].push({ bin, zone: must(zones.get(bin.zoneId), `zone ${bin.zoneId}`) });
      }

      const pickFaces = new Map<string, string>();
      for (const s of await tx.skuWarehouseSetting.findMany({ where: { defaultPickBinId: { not: null } } })) {
        const key = s.warehouseId === refs.warehouses.DIL.id ? "DIL" : "BCU";
        pickFaces.set(`${key}:${s.skuId}`, must(s.defaultPickBinId, "pick face"));
      }

      const ctx: Ctx = {
        tx,
        refs,
        now: new Date(),
        rng: createRng(20261205),
        binsById: new Map(bins.map((b) => [b.id, b])),
        layout,
        pickFaces,
        storageBinBySku: new Map(),
        usedBins: new Set([...pickFaces.values()]),
        gl: { inventory: gl("inventory"), grni: gl("grni"), cogs: gl("cogs"), adjustment: gl("inventory_adjustment") },
      };

      await seedPurchasing(ctx);
      const { shippedOrder, shippedLines } = await seedOutbound(ctx);
      await seedRma(ctx, shippedOrder, shippedLines);
      await seedStockCount(ctx);
      await seedTransferAndReplenishment(ctx);
      await seedLaborHistory(ctx);
    },
    { timeout: 5 * 60_000, maxWait: 30_000 },
  );

  return { skipped: false };
}
