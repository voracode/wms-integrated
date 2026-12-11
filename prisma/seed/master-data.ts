import { hash } from "bcryptjs";

import type {
  AllocationStrategy,
  Batch,
  Bin,
  Courier,
  CostingMethod,
  Role,
  SalesChannel,
  SizeClass,
  Sku,
  Supplier,
  TemperatureClass,
  TrackingType,
  User,
  Warehouse,
  Zone,
  ZoneType,
  AppLocale,
  BusinessUnit,
} from "../../src/generated/prisma/client";

import { seedBusinessUnits, upsertBrand, type BusinessUnitCode } from "./business-units";
import { D, ean13, type Db } from "./context";

export type WarehouseKey = "DIL" | "BCU";
export type UserKey = "admin" | "manager" | "controller" | "operator1" | "operator2" | "operator3" | "auditor";

export interface MasterRefs {
  /** The demo warehouses, catalogue, suppliers and channels all belong to Vorakai (the default unit). */
  units: Record<BusinessUnitCode, BusinessUnit>;
  warehouses: Record<WarehouseKey, Warehouse>;
  zones: Map<string, Zone>; // key: "DIL:AMB"
  bins: Map<string, Bin>; // key: "DIL:A-01-1"
  skus: Map<string, Sku>; // key: SKU code
  defaultBatches: Map<string, Batch>; // key: sku id
  suppliers: Map<string, Supplier>;
  channels: Map<string, SalesChannel>;
  couriers: Map<string, Courier>;
  users: Record<UserKey, User>;
}

// ── layout ───────────────────────────────────────────────────────────────────

interface ZoneSpec {
  code: string;
  name: string;
  type: ZoneType;
  temperature?: TemperatureClass;
}

interface BinSpec {
  code: string;
  zone: string;
  aisle?: string;
  rack?: string;
  level?: string;
  size: SizeClass;
  pickFace?: boolean;
  /** Position on the picking walk; 0 = not on the pick route. */
  sequence: number;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function buildDiliBins(): BinSpec[] {
  const bins: BinSpec[] = [];
  const offRoute = (code: string, zone: string, size: SizeClass = "PALLET") =>
    bins.push({ code, zone, size, sequence: 0 });

  offRoute("RCV-01", "RCV");
  offRoute("RCV-02", "RCV");
  offRoute("QRN-01", "QRN", "MEDIUM");
  offRoute("DMG-01", "DMG", "MEDIUM");
  offRoute("RTN-01", "RTN", "MEDIUM");
  offRoute("STG-01", "STG");
  offRoute("STG-02", "STG");
  offRoute("SHP-01", "SHP");

  let sequence = 0;
  // Serpentine walk: aisle A up the racks, aisle B back down, aisle C up again.
  ["A", "B", "C"].forEach((aisle, aisleIndex) => {
    const racks = aisleIndex % 2 === 0 ? [1, 2, 3, 4] : [4, 3, 2, 1];
    for (const rack of racks) {
      for (const level of [1, 2, 3]) {
        const size: SizeClass = aisle === "C" ? "PALLET" : level === 1 ? "SMALL" : level === 2 ? "MEDIUM" : "LARGE";
        sequence += 10;
        bins.push({
          code: `${aisle}-${pad2(rack)}-${level}`,
          zone: "AMB",
          aisle,
          rack: pad2(rack),
          level: String(level),
          size,
          pickFace: aisle !== "C" && level === 1,
          sequence,
        });
      }
    }
  });

  for (const [prefix, zone, racks, levels] of [
    ["CH", "CHL", [1, 2], [1, 2, 3]],
    ["FZ", "FRZ", [1, 2], [1, 2]],
  ] as const) {
    for (const rack of racks) {
      for (const level of levels) {
        sequence += 10;
        bins.push({
          code: `${prefix}-${pad2(rack)}-${level}`,
          zone,
          aisle: prefix,
          rack: pad2(rack),
          level: String(level),
          size: level === 1 ? "SMALL" : "MEDIUM",
          pickFace: level === 1,
          sequence,
        });
      }
    }
  }
  return bins;
}

function buildBaucauBins(): BinSpec[] {
  const bins: BinSpec[] = [
    { code: "RCV-01", zone: "RCV", size: "PALLET", sequence: 0 },
    { code: "QRN-01", zone: "QRN", size: "MEDIUM", sequence: 0 },
    { code: "STG-01", zone: "STG", size: "PALLET", sequence: 0 },
  ];
  let sequence = 0;
  // Aisle A: shelving (SMALL pick faces on level 1, MEDIUM / LARGE above).
  for (const rack of [1, 2, 3, 4]) {
    for (const level of [1, 2, 3]) {
      sequence += 10;
      bins.push({
        code: `A-${pad2(rack)}-${level}`,
        zone: "AMB",
        aisle: "A",
        rack: pad2(rack),
        level: String(level),
        size: level === 1 ? "SMALL" : level === 2 ? "MEDIUM" : "LARGE",
        pickFace: level === 1,
        sequence,
      });
    }
  }
  // Aisle B: pallet bays for bulk goods such as 25 kg rice sacks.
  for (const level of [1, 2]) {
    sequence += 10;
    bins.push({
      code: `B-01-${level}`,
      zone: "AMB",
      aisle: "B",
      rack: "01",
      level: String(level),
      size: "PALLET",
      sequence,
    });
  }
  for (const level of [1, 2]) {
    sequence += 10;
    bins.push({
      code: `CH-01-${level}`,
      zone: "CHL",
      aisle: "CH",
      rack: "01",
      level: String(level),
      size: "SMALL",
      pickFace: level === 1,
      sequence,
    });
  }
  return bins;
}

const DILI_ZONES: ZoneSpec[] = [
  { code: "RCV", name: "Receiving dock", type: "RECEIVING" },
  { code: "AMB", name: "Ambient storage", type: "STORAGE" },
  { code: "CHL", name: "Chilled storage", type: "STORAGE", temperature: "CHILLED" },
  { code: "FRZ", name: "Frozen storage", type: "STORAGE", temperature: "FROZEN" },
  { code: "QRN", name: "Quarantine", type: "QUARANTINE" },
  { code: "DMG", name: "Damaged goods", type: "DAMAGED" },
  { code: "RTN", name: "Returns", type: "RETURNS" },
  { code: "STG", name: "Outbound staging", type: "STAGING" },
  { code: "SHP", name: "Shipping dock", type: "SHIPPING" },
];

const BAUCAU_ZONES: ZoneSpec[] = [
  { code: "RCV", name: "Receiving dock", type: "RECEIVING" },
  { code: "AMB", name: "Ambient storage", type: "STORAGE" },
  { code: "CHL", name: "Chilled storage", type: "STORAGE", temperature: "CHILLED" },
  { code: "QRN", name: "Quarantine", type: "QUARANTINE" },
  { code: "STG", name: "Outbound staging", type: "STAGING" },
];

// ── catalogue ────────────────────────────────────────────────────────────────

const CATEGORIES = [
  { code: "BEV", name: "Beverages", temp: "AMBIENT" },
  { code: "GRO", name: "Dry grocery", temp: "AMBIENT" },
  { code: "DAI", name: "Dairy & chilled", temp: "CHILLED" },
  { code: "FRO", name: "Frozen food", temp: "FROZEN" },
  { code: "HOU", name: "Household", temp: "AMBIENT" },
  { code: "PCA", name: "Personal care", temp: "AMBIENT" },
  { code: "PHA", name: "Pharmacy & health", temp: "AMBIENT" },
  { code: "ELE", name: "Electronics", temp: "AMBIENT" },
] as const satisfies readonly { code: string; name: string; temp: TemperatureClass }[];

export const SUPPLIER_SPECS = [
  { code: "SUP-AQUA", name: "Aqua Timor Beverages Lda", city: "Dili", country: "TL", terms: 30, lead: 3, contact: "Helder Sarmento" },
  { code: "SUP-KAFE", name: "Timor Highlands Coffee Cooperative", city: "Ermera", country: "TL", terms: 14, lead: 5, contact: "Filomena Gusmão" },
  { code: "SUP-STPL", name: "Dili Staples Distribution Lda", city: "Dili", country: "TL", terms: 30, lead: 4, contact: "Armando Lopes" },
  { code: "SUP-COLD", name: "Pacific Cold Chain Supplies", city: "Dili", country: "TL", terms: 21, lead: 3, contact: "Rosa Barreto" },
  { code: "SUP-HOME", name: "HomeCare & Hygiene Imports", city: "Kupang", country: "ID", terms: 45, lead: 14, contact: "Yohanes Lay" },
  { code: "SUP-PHAR", name: "HealthPlus Pharma Distribution", city: "Kupang", country: "ID", terms: 45, lead: 14, contact: "Dewi Anggraini" },
  { code: "SUP-TECH", name: "Global Tech Electronics Pte Ltd", city: "Singapore", country: "SG", terms: 30, lead: 21, contact: "Daniel Tan" },
] as const;

interface SkuSpec {
  code: string;
  name: string;
  category: (typeof CATEGORIES)[number]["code"];
  brand?: string;
  uom?: string;
  caseQty?: number;
  tracking?: TrackingType;
  /** Shelf life in days; presence turns on expiry handling. */
  shelfLife?: number;
  minRemaining?: number;
  strategy?: AllocationStrategy;
  costing?: CostingMethod;
  cost: number;
  price: number;
  weightKg?: number;
  dims?: readonly [number, number, number];
  temp?: TemperatureClass;
  size: SizeClass;
  supplier: (typeof SUPPLIER_SPECS)[number]["code"];
  /** Fixed pick-face bin in Dili for fast movers. */
  pickFace?: string;
  /** Reorder point / quantity in Dili. */
  rop: number;
  roq: number;
  safety?: number;
}

export const SKU_SPECS: SkuSpec[] = [
  { code: "BEV-WTR-600", name: "Mineral Water 600 ml", category: "BEV", brand: "Aqua Timor", caseQty: 24, tracking: "BATCH", shelfLife: 365, strategy: "FEFO", cost: 0.18, price: 0.35, weightKg: 0.62, dims: [6.5, 6.5, 21], size: "SMALL", supplier: "SUP-AQUA", pickFace: "A-01-1", rop: 600, roq: 2400, safety: 120 },
  { code: "BEV-JUC-1L", name: "Tropical Juice 1 L", category: "BEV", brand: "Aqua Timor", caseQty: 12, tracking: "BATCH", shelfLife: 180, strategy: "FEFO", cost: 0.95, price: 1.6, weightKg: 1.05, dims: [7, 7, 24], size: "MEDIUM", supplier: "SUP-AQUA", rop: 150, roq: 600, safety: 30 },
  { code: "BEV-COF-250", name: "Timor Arabica Coffee Beans 250 g", category: "BEV", brand: "Café Timor", caseQty: 20, tracking: "BATCH", shelfLife: 365, strategy: "FEFO", cost: 3.8, price: 6.5, weightKg: 0.27, dims: [10, 6, 16], size: "SMALL", supplier: "SUP-KAFE", pickFace: "A-02-1", rop: 80, roq: 300, safety: 20 },
  { code: "GRO-RIC-25", name: "Jasmine Rice 25 kg", category: "GRO", brand: "Dili Staples", costing: "FIFO", cost: 17.5, price: 24, weightKg: 25, dims: [70, 40, 12], size: "PALLET", supplier: "SUP-STPL", rop: 40, roq: 200, safety: 10 },
  { code: "GRO-NDL-70", name: "Instant Noodles 70 g", category: "GRO", brand: "Mie Cepat", caseQty: 40, tracking: "BATCH", shelfLife: 270, strategy: "FEFO", cost: 0.22, price: 0.4, weightKg: 0.08, dims: [14, 10, 4], size: "SMALL", supplier: "SUP-STPL", pickFace: "A-03-1", rop: 800, roq: 4000, safety: 200 },
  { code: "GRO-OIL-1L", name: "Cooking Oil 1 L", category: "GRO", brand: "Dili Staples", caseQty: 12, tracking: "BATCH", shelfLife: 540, strategy: "FEFO", cost: 1.65, price: 2.4, weightKg: 0.95, dims: [8, 8, 25], size: "MEDIUM", supplier: "SUP-STPL", pickFace: "B-01-1", rop: 120, roq: 480, safety: 24 },
  { code: "GRO-SUG-1K", name: "White Sugar 1 kg", category: "GRO", brand: "Dili Staples", caseQty: 20, costing: "FIFO", cost: 0.85, price: 1.3, weightKg: 1, dims: [12, 8, 20], size: "MEDIUM", supplier: "SUP-STPL", pickFace: "B-02-1", rop: 200, roq: 800, safety: 40 },
  { code: "DAI-MLK-1L", name: "Fresh Milk 1 L", category: "DAI", brand: "Pacific Farms", caseQty: 12, tracking: "BATCH", shelfLife: 14, strategy: "FEFO", minRemaining: 4, cost: 1.1, price: 1.8, weightKg: 1.04, dims: [7, 7, 22], temp: "CHILLED", size: "MEDIUM", supplier: "SUP-COLD", pickFace: "CH-01-1", rop: 100, roq: 360, safety: 24 },
  { code: "DAI-YOG-150", name: "Plain Yoghurt 150 g", category: "DAI", brand: "Pacific Farms", caseQty: 24, tracking: "BATCH", shelfLife: 21, strategy: "FEFO", minRemaining: 5, cost: 0.45, price: 0.8, weightKg: 0.16, dims: [7, 7, 8], temp: "CHILLED", size: "SMALL", supplier: "SUP-COLD", rop: 150, roq: 480, safety: 36 },
  { code: "FRO-CHK-1K", name: "Frozen Chicken Breast 1 kg", category: "FRO", brand: "Pacific Farms", caseQty: 10, tracking: "BATCH", shelfLife: 180, strategy: "FEFO", minRemaining: 30, cost: 5.2, price: 7.9, weightKg: 1, dims: [25, 15, 6], temp: "FROZEN", size: "MEDIUM", supplier: "SUP-COLD", pickFace: "FZ-01-1", rop: 60, roq: 240, safety: 12 },
  { code: "FRO-TUN-500", name: "Frozen Tuna Steaks 500 g", category: "FRO", brand: "Banda Seas", caseQty: 10, tracking: "BATCH", shelfLife: 240, strategy: "FEFO", minRemaining: 30, cost: 4.1, price: 6.5, weightKg: 0.5, dims: [22, 14, 4], temp: "FROZEN", size: "SMALL", supplier: "SUP-COLD", rop: 60, roq: 180, safety: 12 },
  { code: "HOU-DET-2K", name: "Laundry Detergent 2 kg", category: "HOU", brand: "CleanWave", caseQty: 6, cost: 4.3, price: 6.2, weightKg: 2.1, dims: [22, 12, 28], size: "LARGE", supplier: "SUP-HOME", rop: 40, roq: 180, safety: 10 },
  { code: "HOU-SOA-100", name: "Hand Soap Bar 100 g", category: "HOU", brand: "CleanWave", caseQty: 48, cost: 0.3, price: 0.6, weightKg: 0.11, dims: [9, 6, 3], size: "SMALL", supplier: "SUP-HOME", pickFace: "A-04-1", rop: 300, roq: 1440, safety: 60 },
  { code: "HOU-TPR-12", name: "Toilet Paper 12 Rolls", category: "HOU", brand: "SoftTouch", caseQty: 4, cost: 3.2, price: 4.9, weightKg: 1.1, dims: [40, 25, 12], size: "LARGE", supplier: "SUP-HOME", rop: 40, roq: 160, safety: 10 },
  { code: "PCA-SHA-200", name: "Shampoo 200 ml", category: "PCA", brand: "Pure Hair", caseQty: 24, tracking: "BATCH", shelfLife: 730, strategy: "FEFO", cost: 1.4, price: 2.5, weightKg: 0.23, dims: [5.5, 5.5, 18], size: "SMALL", supplier: "SUP-HOME", rop: 100, roq: 480, safety: 24 },
  { code: "PCA-TPA-100", name: "Toothpaste 100 g", category: "PCA", brand: "BrightSmile", caseQty: 48, tracking: "BATCH", shelfLife: 730, strategy: "FEFO", cost: 0.75, price: 1.4, weightKg: 0.12, dims: [3.5, 3.5, 17], size: "SMALL", supplier: "SUP-HOME", rop: 150, roq: 720, safety: 30 },
  { code: "PHA-PAR-500", name: "Paracetamol 500 mg (20 tablets)", category: "PHA", brand: "HealthPlus", caseQty: 100, tracking: "BATCH", shelfLife: 730, minRemaining: 180, strategy: "FEFO", cost: 0.6, price: 1.2, weightKg: 0.04, dims: [9, 5, 1.5], size: "SMALL", supplier: "SUP-PHAR", pickFace: "B-03-1", rop: 200, roq: 1000, safety: 50 },
  { code: "PHA-ORS-SAC", name: "Oral Rehydration Salts (sachet)", category: "PHA", brand: "HealthPlus", caseQty: 200, tracking: "BATCH", shelfLife: 730, minRemaining: 180, strategy: "FEFO", cost: 0.15, price: 0.35, weightKg: 0.025, dims: [10, 7, 0.5], size: "SMALL", supplier: "SUP-PHAR", rop: 400, roq: 2000, safety: 100 },
  { code: "ELE-LED-9W", name: "LED Bulb 9 W", category: "ELE", brand: "LumaTech", caseQty: 50, cost: 1.1, price: 2.2, weightKg: 0.08, dims: [6, 6, 11], size: "SMALL", supplier: "SUP-TECH", pickFace: "B-04-1", rop: 200, roq: 1000, safety: 40 },
  { code: "ELE-CHG-C20", name: "USB-C Fast Charger 20 W", category: "ELE", brand: "LumaTech", caseQty: 20, tracking: "SERIAL", cost: 6.5, price: 12.9, weightKg: 0.12, dims: [7, 7, 4], size: "SMALL", supplier: "SUP-TECH", rop: 6, roq: 40, safety: 2 },
  { code: "ELE-PHN-A15", name: "Smartphone 128 GB (Android)", category: "ELE", brand: "Nova", tracking: "SERIAL", costing: "FIFO", cost: 135, price: 189, weightKg: 0.45, dims: [18, 10, 6], size: "SMALL", supplier: "SUP-TECH", rop: 4, roq: 20, safety: 1 },
  { code: "ELE-SOL-LAN", name: "Solar Lantern", category: "ELE", brand: "LumaTech", caseQty: 10, cost: 8.4, price: 14.5, weightKg: 0.4, dims: [14, 14, 20], size: "MEDIUM", supplier: "SUP-TECH", rop: 20, roq: 100, safety: 5 },
];

/** Staples also stocked at the regional hub in Baucau (reorder point = 1/3 of Dili). */
const BAUCAU_SKUS = new Set([
  "BEV-WTR-600", "BEV-JUC-1L", "GRO-RIC-25", "GRO-NDL-70", "GRO-OIL-1L", "GRO-SUG-1K",
  "HOU-SOA-100", "HOU-DET-2K", "PHA-PAR-500", "PHA-ORS-SAC", "ELE-LED-9W", "ELE-SOL-LAN",
]);

// ── seeding ──────────────────────────────────────────────────────────────────

async function seedWarehouses(db: Db): Promise<Record<WarehouseKey, Warehouse>> {
  const dili = await db.warehouse.upsert({
    where: { code: "DIL" },
    create: {
      code: "DIL",
      name: "Dili Main Distribution Center",
      addressLine1: "Industrial Zone, Comoro",
      city: "Dili",
      municipality: "Dili",
      postalCode: "0000",
      contactName: "Maria Soares",
      contactPhone: "+670 7700 0101",
      contactEmail: "dili@wms.local",
      externalId: "PLANT-DIL",
    },
    update: { name: "Dili Main Distribution Center" },
  });
  const baucau = await db.warehouse.upsert({
    where: { code: "BCU" },
    create: {
      code: "BCU",
      name: "Baucau Regional Hub",
      addressLine1: "Zona Industrial, Baucau Town",
      city: "Baucau",
      municipality: "Baucau",
      contactName: "Lucia Amaral",
      contactPhone: "+670 7700 0202",
      contactEmail: "baucau@wms.local",
      externalId: "PLANT-BCU",
    },
    update: { name: "Baucau Regional Hub" },
  });
  return { DIL: dili, BCU: baucau };
}

async function seedLayout(
  db: Db,
  warehouses: Record<WarehouseKey, Warehouse>,
): Promise<{ zones: Map<string, Zone>; bins: Map<string, Bin> }> {
  const zones = new Map<string, Zone>();
  const bins = new Map<string, Bin>();

  const layouts: [WarehouseKey, ZoneSpec[], BinSpec[]][] = [
    ["DIL", DILI_ZONES, buildDiliBins()],
    ["BCU", BAUCAU_ZONES, buildBaucauBins()],
  ];

  for (const [key, zoneSpecs, binSpecs] of layouts) {
    const warehouse = warehouses[key];
    for (const spec of zoneSpecs) {
      const zone = await db.zone.upsert({
        where: { warehouseId_code: { warehouseId: warehouse.id, code: spec.code } },
        create: {
          warehouseId: warehouse.id,
          code: spec.code,
          name: spec.name,
          type: spec.type,
          temperatureClass: spec.temperature ?? "AMBIENT",
        },
        update: { name: spec.name },
      });
      zones.set(`${key}:${spec.code}`, zone);
    }

    for (const spec of binSpecs) {
      const zone = zones.get(`${key}:${spec.zone}`);
      if (!zone) throw new Error(`Unknown zone ${spec.zone} for bin ${spec.code}`);
      const bin = await db.bin.upsert({
        where: { warehouseId_code: { warehouseId: warehouse.id, code: spec.code } },
        create: {
          warehouseId: warehouse.id,
          zoneId: zone.id,
          code: spec.code,
          barcode: `BIN-${key}-${spec.code}`,
          aisle: spec.aisle,
          rack: spec.rack,
          level: spec.level,
          position: "1",
          pickSequence: spec.sequence,
          sizeClass: spec.size,
          isPickFace: spec.pickFace ?? false,
          maxWeightKg: spec.size === "PALLET" ? 1000 : spec.size === "LARGE" ? 150 : 60,
        },
        update: { pickSequence: spec.sequence },
      });
      bins.set(`${key}:${spec.code}`, bin);
    }
  }
  return { zones, bins };
}

/**
 * Branditall's own logical warehouse in the Vorakai building, its Mr. Loriku brand and the ML-TOKO channel through
 * which the Mr. Loriku shop orders its replenishment (the shop's online orders ship from the shop, not from here).
 * Kept apart from the Vorakai seed above: nothing of Vorakai's refers to it, and it holds no demo stock.
 */
async function seedBranditall(db: Db, units: Record<BusinessUnitCode, BusinessUnit>): Promise<void> {
  const businessUnitId = units.BRD.id;
  const warehouse = await db.warehouse.upsert({
    where: { code: "BRD-DIL" },
    create: {
      code: "BRD-DIL",
      name: "Branditall Warehouse (Vorakai building)",
      businessUnitId,
      addressLine1: "Industrial Zone, Comoro",
      city: "Dili",
      municipality: "Dili",
      contactEmail: "branditall@wms.local",
    },
    update: {},
  });
  const zones = new Map<string, string>();
  for (const spec of BAUCAU_ZONES) {
    const zone = await db.zone.upsert({
      where: { warehouseId_code: { warehouseId: warehouse.id, code: spec.code } },
      create: { warehouseId: warehouse.id, code: spec.code, name: spec.name, type: spec.type, temperatureClass: spec.temperature ?? "AMBIENT" },
      update: {},
    });
    zones.set(spec.code, zone.id);
  }
  for (const spec of buildBaucauBins()) {
    const zoneId = zones.get(spec.zone);
    if (!zoneId) throw new Error(`Unknown zone ${spec.zone} for bin ${spec.code}`);
    await db.bin.upsert({
      where: { warehouseId_code: { warehouseId: warehouse.id, code: spec.code } },
      create: {
        warehouseId: warehouse.id, zoneId, code: spec.code, barcode: `BIN-BRD-${spec.code}`, aisle: spec.aisle, rack: spec.rack, level: spec.level, position: "1",
        pickSequence: spec.sequence, sizeClass: spec.size, isPickFace: spec.pickFace ?? false, maxWeightKg: spec.size === "PALLET" ? 1000 : spec.size === "LARGE" ? 150 : 60,
      },
      update: {},
    });
  }

  const ml = await upsertBrand(db, businessUnitId, "Mr. Loriku");
  if (!ml.logoUrl) await db.brand.update({ where: { id: ml.id }, data: { logoUrl: "/brand/ml.png" } });

  await db.salesChannel.upsert({
    where: { code: "ML-TOKO" },
    create: { code: "ML-TOKO", name: "Mr. Loriku shop replenishment", type: "MANUAL", fulfilment: "STORE_REPLENISHMENT", businessUnitId, atpSharePercent: D(100), slaHours: 48 },
    update: {},
  });
}

async function seedPutawayRules(db: Db, refs: Pick<MasterRefs, "warehouses" | "zones">): Promise<void> {
  const dili = refs.warehouses.DIL;
  const zone = (code: string) => {
    const z = refs.zones.get(`DIL:${code}`);
    if (!z) throw new Error(`Missing zone DIL:${code}`);
    return z;
  };
  const rules = [
    { name: "Frozen goods → frozen storage", priority: 10, temperatureClass: "FROZEN" as const, zone: "FRZ", pickFace: true },
    { name: "Chilled goods → chilled storage", priority: 20, temperatureClass: "CHILLED" as const, zone: "CHL", pickFace: true },
    { name: "Small ambient items → ambient pick faces", priority: 30, temperatureClass: "AMBIENT" as const, sizeClass: "SMALL" as const, zone: "AMB", pickFace: true },
    { name: "Everything else → ambient storage", priority: 90, zone: "AMB", pickFace: false },
  ];
  if ((await db.putawayRule.count({ where: { warehouseId: dili.id } })) > 0) return;
  for (const rule of rules) {
    await db.putawayRule.create({
      data: {
        warehouseId: dili.id,
        name: rule.name,
        priority: rule.priority,
        temperatureClass: rule.temperatureClass ?? null,
        sizeClass: rule.sizeClass ?? null,
        targetZoneId: zone(rule.zone).id,
        preferPickFace: rule.pickFace,
      },
    });
  }
}

async function seedSuppliers(db: Db, businessUnitId: string): Promise<Map<string, Supplier>> {
  const suppliers = new Map<string, Supplier>();
  for (const s of SUPPLIER_SPECS) {
    const supplier = await db.supplier.upsert({
      where: { businessUnitId_code: { businessUnitId, code: s.code } },
      create: {
        businessUnitId,
        code: s.code,
        name: s.name,
        contactName: s.contact,
        email: `${s.code.toLowerCase()}@supplier.example`,
        city: s.city,
        country: s.country,
        paymentTermsDays: s.terms,
        leadTimeDays: s.lead,
        source: "ERP",
        externalId: `VEND-${s.code.slice(4)}`,
      },
      update: { name: s.name },
    });
    suppliers.set(s.code, supplier);
  }
  return suppliers;
}

async function seedCatalogue(
  db: Db,
  refs: Pick<MasterRefs, "units" | "warehouses" | "bins" | "suppliers">,
): Promise<{ skus: Map<string, Sku>; defaultBatches: Map<string, Batch> }> {
  const businessUnitId = refs.units.VRK.id;
  const categories = new Map<string, string>();
  for (const c of CATEGORIES) {
    const category = await db.skuCategory.upsert({
      where: { code: c.code },
      create: { code: c.code, name: c.name, defaultTemperatureClass: c.temp },
      update: { name: c.name },
    });
    categories.set(c.code, category.id);
  }

  const skus = new Map<string, Sku>();
  const defaultBatches = new Map<string, Batch>();

  for (const [index, spec] of SKU_SPECS.entries()) {
    const categoryId = categories.get(spec.category);
    const supplier = refs.suppliers.get(spec.supplier);
    if (!categoryId || !supplier) throw new Error(`Bad reference in SKU ${spec.code}`);
    const brand = spec.brand ? await upsertBrand(db, businessUnitId, spec.brand) : null;

    const data = {
      name: spec.name,
      categoryId,
      businessUnitId,
      brandId: brand?.id ?? null,
      brand: spec.brand ?? null,
      baseUom: spec.uom ?? "EA",
      unitsPerCase: spec.caseQty ?? null,
      trackingType: spec.tracking ?? ("NONE" as TrackingType),
      hasExpiry: spec.shelfLife !== undefined,
      shelfLifeDays: spec.shelfLife ?? null,
      minRemainingShelfLifeDays: spec.minRemaining ?? null,
      allocationStrategy: spec.strategy ?? ("FIFO" as AllocationStrategy),
      costingMethod: spec.costing ?? ("MOVING_AVERAGE" as CostingMethod),
      standardCost: D(spec.cost),
      listPrice: D(spec.price),
      weightKg: spec.weightKg === undefined ? null : D(spec.weightKg),
      lengthCm: spec.dims ? D(spec.dims[0]) : null,
      widthCm: spec.dims ? D(spec.dims[1]) : null,
      heightCm: spec.dims ? D(spec.dims[2]) : null,
      temperatureClass: spec.temp ?? ("AMBIENT" as TemperatureClass),
      sizeClass: spec.size,
      source: "ERP" as const,
      externalId: `ITEM-${spec.code}`,
      // Fast movers are class A; the long tail is C. Phase 7 recomputes this.
      abcClass: (spec.rop >= 300 ? "A" : spec.rop >= 100 ? "B" : "C") as "A" | "B" | "C",
    };
    // Re-running the seed must never rewrite a SKU that has been edited (tracking, costing, prices, ABC class…):
    // the catalogue is only created, never overwritten.
    const sku = await db.sku.upsert({
      where: { businessUnitId_code: { businessUnitId, code: spec.code } },
      create: { code: spec.code, ...data },
      update: {},
    });
    skus.set(spec.code, sku);

    // Barcodes: a unit EAN-13 and, where sold in cases, a case EAN-13.
    const unitBarcode = ean13(`200${String(index + 1).padStart(9, "0")}`);
    await db.skuBarcode.upsert({
      where: { businessUnitId_barcode: { businessUnitId, barcode: unitBarcode } },
      create: { skuId: sku.id, barcode: unitBarcode, type: "EAN13", packQty: 1, isPrimary: true },
      update: {},
    });
    if (spec.caseQty) {
      const caseBarcode = ean13(`201${String(index + 1).padStart(9, "0")}`);
      await db.skuBarcode.upsert({
        where: { businessUnitId_barcode: { businessUnitId, barcode: caseBarcode } },
        create: { skuId: sku.id, barcode: caseBarcode, type: "EAN13", packQty: spec.caseQty },
        update: {},
      });
    }

    // Every SKU owns one default batch; batch-tracked goods get real lots on receipt.
    const defaultBatch = await db.batch.upsert({
      where: { skuId_batchNo: { skuId: sku.id, batchNo: "DEFAULT" } },
      create: { skuId: sku.id, batchNo: "DEFAULT", isDefault: true, notes: "System batch for untracked stock" },
      update: {},
    });
    defaultBatches.set(sku.id, defaultBatch);

    await db.skuSupplier.upsert({
      where: { skuId_supplierId: { skuId: sku.id, supplierId: supplier.id } },
      create: {
        skuId: sku.id,
        supplierId: supplier.id,
        supplierSku: `${spec.supplier.slice(4)}-${spec.code}`,
        unitCost: D(spec.cost),
        minOrderQty: D(spec.caseQty ?? 1),
        isPreferred: true,
      },
      update: {},
    });

    const diliBin = spec.pickFace ? refs.bins.get(`DIL:${spec.pickFace}`) : undefined;
    await db.skuWarehouseSetting.upsert({
      where: { skuId_warehouseId: { skuId: sku.id, warehouseId: refs.warehouses.DIL.id } },
      create: {
        skuId: sku.id,
        warehouseId: refs.warehouses.DIL.id,
        reorderPoint: D(spec.rop),
        reorderQty: D(spec.roq),
        minStock: D(Math.round(spec.rop / 2)),
        maxStock: D(spec.rop + spec.roq),
        safetyStock: D(spec.safety ?? 0),
        defaultPickBinId: diliBin?.id ?? null,
      },
      update: {},
    });
    if (BAUCAU_SKUS.has(spec.code)) {
      await db.skuWarehouseSetting.upsert({
        where: { skuId_warehouseId: { skuId: sku.id, warehouseId: refs.warehouses.BCU.id } },
        create: {
          skuId: sku.id,
          warehouseId: refs.warehouses.BCU.id,
          reorderPoint: D(Math.max(1, Math.round(spec.rop / 3))),
          reorderQty: D(Math.max(1, Math.round(spec.roq / 3))),
          safetyStock: D(Math.round((spec.safety ?? 0) / 3)),
        },
        update: {},
      });
    }
  }
  return { skus, defaultBatches };
}

async function seedChannelsAndCouriers(
  db: Db,
  skus: Map<string, Sku>,
): Promise<{ channels: Map<string, SalesChannel>; couriers: Map<string, Courier> }> {
  const channelSpecs = [
    { code: "MKT-TL", name: "Timor Online Marketplace", type: "MARKETPLACE" as const, atp: 80, sla: 24 },
    { code: "WEB-TL", name: "Company Web Store", type: "ECOMMERCE" as const, atp: 100, sla: 12 },
    { code: "B2B-TL", name: "B2B Retailer Portal", type: "B2B" as const, atp: 100, sla: 48 },
  ];
  const channels = new Map<string, SalesChannel>();
  for (const c of channelSpecs) {
    const channel = await db.salesChannel.upsert({
      where: { code: c.code },
      create: { code: c.code, name: c.name, type: c.type, atpSharePercent: D(c.atp), slaHours: c.sla },
      update: { name: c.name },
    });
    channels.set(c.code, channel);
  }

  // Everything except pharmacy is listed on the marketplace and the web store.
  for (const code of ["MKT-TL", "WEB-TL"]) {
    const channel = channels.get(code);
    if (!channel) continue;
    for (const spec of SKU_SPECS.filter((s) => s.category !== "PHA")) {
      const sku = skus.get(spec.code);
      if (!sku) continue;
      await db.channelListing.upsert({
        where: { salesChannelId_skuId: { salesChannelId: channel.id, skuId: sku.id } },
        create: { salesChannelId: channel.id, skuId: sku.id, externalSku: `${code}-${spec.code}` },
        update: {},
      });
    }
  }

  const courierSpecs = [
    { code: "DILI-EXP", name: "Dili Express", services: ["SAME_DAY", "STANDARD"], url: "https://track.example.com/dili-express/{awb}" },
    { code: "ISL-CARGO", name: "Island Cargo Lines", services: ["STANDARD", "ECONOMY"], url: "https://track.example.com/island-cargo/{awb}" },
    { code: "REG-FRT", name: "Regional Freight Services", services: ["FREIGHT"], url: "https://track.example.com/regional-freight/{awb}" },
    // Branditall's own van, which restocks the Mr. Loriku shop from BRD-DIL: no tracking site, not booked through the TMS.
    { code: "BRD-VAN", name: "Branditall own van", services: ["SAME_DAY"], url: null, tms: false },
  ];
  const couriers = new Map<string, Courier>();
  for (const c of courierSpecs) {
    const courier = await db.courier.upsert({
      where: { code: c.code },
      create: { code: c.code, name: c.name, serviceLevels: c.services, trackingUrlTemplate: c.url, tmsCarrierCode: c.tms === false ? null : c.code },
      update: { name: c.name },
    });
    couriers.set(c.code, courier);
  }
  return { channels, couriers };
}

async function seedSettings(db: Db): Promise<void> {
  const settings: { key: string; value: unknown; description: string }[] = [
    { key: "finance.gl.inventory", value: { code: "1300", name: "Inventory" }, description: "GL account for stock on hand" },
    { key: "finance.gl.grni", value: { code: "2105", name: "Goods Received Not Invoiced" }, description: "GRNI accrual account" },
    { key: "finance.gl.cogs", value: { code: "5000", name: "Cost of Goods Sold" }, description: "COGS expense account" },
    { key: "finance.gl.inventory_adjustment", value: { code: "5900", name: "Inventory Adjustment" }, description: "Count variances and write-offs" },
    { key: "stock_count.approval_threshold_usd", value: 100, description: "Variance value above which a count must be approved by a manager" },
    { key: "inbound.over_receipt_tolerance_percent", value: 5, description: "Receiving may exceed the open PO quantity by this percentage" },
    { key: "outbound.sla.at_risk_minutes", value: 120, description: "Orders due within this window are flagged AT_RISK" },
    { key: "inventory.expiry_alert_days", value: [30, 60, 90], description: "Days-to-expiry thresholds for batch alerts" },
    { key: "replenishment.auto_draft_enabled", value: true, description: "Draft purchase requisitions when stock reaches the reorder point" },
    { key: "atp.push_enabled", value: true, description: "Push Available-to-Promise stock to sales channels" },
  ];
  for (const s of settings) {
    await db.systemSetting.upsert({
      where: { key: s.key },
      create: { key: s.key, value: s.value as never, description: s.description },
      update: {},
    });
  }
}

interface UserSpec {
  key: UserKey;
  email: string;
  name: string;
  role: Role;
  locale: AppLocale;
  code: string;
  warehouses: WarehouseKey[];
  allWarehouses?: boolean;
}

const USER_SPECS: UserSpec[] = [
  { key: "admin", email: "admin@wms.local", name: "System Administrator", role: "SUPER_ADMIN", locale: "en", code: "EMP-001", warehouses: [], allWarehouses: true },
  { key: "manager", email: "manager@wms.local", name: "Maria Soares", role: "WAREHOUSE_MANAGER", locale: "pt", code: "EMP-002", warehouses: ["DIL", "BCU"] },
  { key: "controller", email: "controller@wms.local", name: "José Guterres", role: "INVENTORY_CONTROLLER", locale: "en", code: "EMP-003", warehouses: ["DIL"] },
  { key: "operator1", email: "operator1@wms.local", name: "Ana Pereira", role: "OPERATOR", locale: "tet", code: "EMP-004", warehouses: ["DIL"] },
  { key: "operator2", email: "operator2@wms.local", name: "João Ximenes", role: "OPERATOR", locale: "tet", code: "EMP-005", warehouses: ["DIL"] },
  { key: "operator3", email: "operator3@wms.local", name: "Lúcia Amaral", role: "OPERATOR", locale: "tet", code: "EMP-006", warehouses: ["BCU"] },
  { key: "auditor", email: "auditor@wms.local", name: "Paulo Belo", role: "FINANCE_AUDITOR", locale: "en", code: "EMP-007", warehouses: [], allWarehouses: true },
];

async function seedUsers(
  db: Db,
  warehouses: Record<WarehouseKey, Warehouse>,
  password: string,
  options: { adminOnly: boolean },
): Promise<Record<UserKey, User>> {
  // One shared password; hashed once, bcrypt cost 12.
  const passwordHash = await hash(password, 12);
  const users = {} as Record<UserKey, User>;

  // A real deployment gets exactly one account to start from, to be changed on first sign-in. The six
  // demo accounts (all sharing a password) exist only in development.
  for (const spec of options.adminOnly ? USER_SPECS.filter((s) => s.role === "SUPER_ADMIN") : USER_SPECS) {
    const [firstWarehouse] = spec.warehouses;
    const user = await db.user.upsert({
      where: { email: spec.email },
      create: {
        email: spec.email,
        name: spec.name,
        passwordHash,
        role: spec.role,
        locale: spec.locale,
        employeeCode: spec.code,
        allWarehouses: spec.allWarehouses ?? false,
        // Group-wide users see every business unit; the others the units of the warehouses they work in.
        allBusinessUnits: spec.allWarehouses ?? false,
        defaultWarehouseId: firstWarehouse ? warehouses[firstWarehouse].id : warehouses.DIL.id,
        passwordChangedAt: new Date(),
        mustChangePassword: options.adminOnly,
      },
      // A re-seed touches nothing of an existing user: not the password, and NOT the role or the active flag
      // (it would otherwise re-enable a disabled administrator or undo a demotion).
      update: {},
    });
    users[spec.key] = user;

    for (const [index, key] of spec.warehouses.entries()) {
      await db.userWarehouse.upsert({
        where: { userId_warehouseId: { userId: user.id, warehouseId: warehouses[key].id } },
        create: { userId: user.id, warehouseId: warehouses[key].id, isDefault: index === 0 },
        update: {},
      });
    }
    for (const businessUnitId of new Set(spec.warehouses.map((key) => warehouses[key].businessUnitId))) {
      await db.userBusinessUnit.upsert({
        where: { userId_businessUnitId: { userId: user.id, businessUnitId } },
        create: { userId: user.id, businessUnitId },
        update: {},
      });
    }
  }
  return users;
}

export async function seedMasterData(db: Db, options: { password: string; adminOnly?: boolean }): Promise<MasterRefs> {
  // Business units first: warehouses, suppliers and channels below are created without a unit and fall into the
  // default unit (Vorakai).
  const units = await seedBusinessUnits(db);
  const warehouses = await seedWarehouses(db);
  const { zones, bins } = await seedLayout(db, warehouses);
  await seedPutawayRules(db, { warehouses, zones });
  const suppliers = await seedSuppliers(db, units.VRK.id);
  const { skus, defaultBatches } = await seedCatalogue(db, { units, warehouses, bins, suppliers });
  const { channels, couriers } = await seedChannelsAndCouriers(db, skus);
  await seedBranditall(db, units);
  await seedSettings(db);
  const users = await seedUsers(db, warehouses, options.password, { adminOnly: options.adminOnly ?? false });

  return { units, warehouses, zones, bins, skus, defaultBatches, suppliers, channels, couriers, users };
}
