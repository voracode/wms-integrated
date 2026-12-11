import { readFileSync } from "node:fs";
import path from "node:path";

import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import { defaultLocale, isLocale, localeMeta, locales, matchLocale, resolveIntlLocale, type Locale } from "../config";

const root = process.cwd();

function loadMessages(locale: Locale): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(root, "messages", `${locale}.json`), "utf8")) as Record<string, unknown>;
}

/** { a: { b: "x" } } → { "a.b": "x" } */
function flatten(node: unknown, prefix = ""): Record<string, string> {
  if (typeof node === "string") return { [prefix]: node };
  if (node && typeof node === "object") {
    return Object.entries(node).reduce<Record<string, string>>(
      (acc, [key, value]) => ({ ...acc, ...flatten(value, prefix ? `${prefix}.${key}` : key) }),
      {},
    );
  }
  throw new Error(`Unsupported message value at "${prefix}"`);
}

/** Top-level ICU argument names, e.g. "{count, plural, …}" → "count". */
const argNames = (message: string): string[] =>
  [...message.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1] as string).sort();

const flat = Object.fromEntries(locales.map((l) => [l, flatten(loadMessages(l))])) as Record<Locale, Record<string, string>>;
const englishKeys = Object.keys(flat.en).sort();

describe("locale configuration", () => {
  it("supports en (default), tet, pt, id", () => {
    expect([...locales]).toEqual(["en", "tet", "pt", "id"]);
    expect(defaultLocale).toBe("en");
    expect(isLocale("tet")).toBe(true);
    expect(isLocale("fr")).toBe(false);
  });

  it("has switcher metadata for every locale", () => {
    expect(locales.map((l) => localeMeta[l].short)).toEqual(["EN", "TET", "PT", "ID"]);
    expect(resolveIntlLocale("tet")).toBe("pt-TL");
    expect(resolveIntlLocale("nope")).toBe("en-US");
  });

  it("matches Accept-Language with q-weights and primary subtags", () => {
    expect(matchLocale(null)).toBe("en");
    expect(matchLocale("pt-BR,pt;q=0.9,en;q=0.8")).toBe("pt");
    expect(matchLocale("fr-FR,id;q=0.7,en;q=0.5")).toBe("id");
    expect(matchLocale("tet-TL")).toBe("tet");
    expect(matchLocale("en;q=0.2, pt;q=0.9")).toBe("pt");
    expect(matchLocale("fr, de;q=0.8, *;q=0.1")).toBe("en");
    expect(matchLocale("pt;q=0")).toBe("en");
  });
});

describe.each(locales.filter((l) => l !== "en"))("messages/%s.json", (locale) => {
  const messages = flat[locale];

  it("has exactly the same keys as English (nothing missing, nothing extra)", () => {
    const keys = Object.keys(messages).sort();
    expect(englishKeys.filter((k) => !(k in messages))).toEqual([]);
    expect(keys.filter((k) => !(k in flat.en))).toEqual([]);
  });

  it("keeps the same ICU arguments as English", () => {
    const mismatched = englishKeys.filter(
      (key) => key in messages && argNames(messages[key] as string).join() !== argNames(flat.en[key] as string).join(),
    );
    expect(mismatched).toEqual([]);
  });

  it("has no empty or placeholder strings", () => {
    // "Todos" and "Método" are real Portuguese words (and JS's \b is ASCII-only, so "Método" would
    // look like a standalone "todo"), so the TODO marker is matched case-sensitively, apart from the rest.
    const bad = Object.entries(messages).filter(([, v]) => v.trim() === "" || /(^|[^\p{L}])TODO([^\p{L}]|$)/u.test(v) || /lorem ipsum|(^|[^\p{L}])xxx([^\p{L}]|$)/iu.test(v));
    expect(bad).toEqual([]);
  });
});

describe.each(locales)("ICU syntax in %s", (locale) => {
  it("every message compiles and formats without errors", () => {
    const errors: string[] = [];
    const translator = createTranslator({
      locale,
      messages: loadMessages(locale) as never,
      onError: (error) => errors.push(error.message),
    });

    // Arguments come from the English message itself, so every new key is exercised
    // automatically. A number satisfies both plain and plural arguments.
    for (const key of englishKeys) {
      const values = Object.fromEntries(argNames(flat.en[key] as string).map((name) => [name, 2]));
      (translator as unknown as (k: string, v: object) => string)(key, values);
    }

    expect(errors).toEqual([]);
  });
});

describe("enum coverage against prisma/schema.prisma", () => {
  const schema = readFileSync(path.join(root, "prisma", "schema.prisma"), "utf8");
  const enums = new Map<string, string[]>(
    [...schema.matchAll(/^enum\s+(\w+)\s*\{([^}]*)\}/gm)].map(([, name, body]) => [
      name as string,
      (body as string)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("//")),
    ]),
  );

  /** Enum → message namespace holding one label per value. */
  const labelled: Record<string, string> = {
    Role: "roles",
    StockMovementType: "movement",
    AdjustmentReason: "adjustmentReason",
    RmaReason: "rmaReason",
    StockCountType: "countType",
    OrderPriority: "priority",
    ZoneType: "zoneType",
    TemperatureClass: "temperature",
    SizeClass: "sizeClass",
    TrackingType: "tracking",
    AbcClass: "abc",
    LaborActivity: "laborActivity",
    IntegrationSystem: "system",
    CostingMethod: "costing",
    AllocationStrategy: "costing",
    TransferKind: "inventory.transfers.kinds",
    SettlementKind: "finance.interUnit.kinds",
    ChannelFulfilment: "channels.fulfilments",
    // Lifecycle enums share one flat "status" namespace.
    ...Object.fromEntries(
      [
        "PurchaseOrderStatus", "GoodsReceiptStatus", "QcStatus", "PutawayStatus", "TransferStatus",
        "StockCountStatus", "CountLineStatus", "RequisitionStatus", "SalesOrderStatus", "PickWaveStatus",
        "PickTaskStatus", "PackageStatus", "ShipmentStatus", "ManifestStatus", "RmaStatus", "RmaDisposition",
        "StockStatus", "BatchStatus", "SerialStatus", "SkuStatus", "BinStatus", "AllocationStatus",
        "JournalStatus", "OutboxStatus", "DeliveryStatus", "ClaimStatus",
      ].map((name) => [name, "status"]),
    ),
  };

  /**
   * Enums that are not (yet) shown as a label. Adding a new enum to the schema
   * fails this suite until it is either mapped above or listed here on purpose.
   */
  const notDisplayed: Record<string, string> = {
    AppLocale: "rendered from localeMeta (endonyms)",
    ThemePreference: "rendered from the `theme` namespace",
    BarcodeType: "technical; shown as the raw symbology name",
    DocumentSource: "technical; shown as the raw source name",
    IdempotencyStatus: "internal API state, never shown",
    AuditSource: "technical; shown as the raw source name",
    // Added with the screens that show them:
    ReferenceType: "Phase 4 (ledger viewer)",
    RequisitionTrigger: "Phase 4 (replenishment drafts)",
    PickStrategy: "Phase 5 (wave planning)",
    SalesChannelType: "Phase 3/5 (channel master data)",
    JournalType: "no screen lists journals (they are served to the accounting system by the REST API)",
  };

  it("parses the enums from the schema", () => {
    expect(enums.size).toBeGreaterThan(40);
    expect(enums.get("Role")).toEqual([
      "SUPER_ADMIN", "WAREHOUSE_MANAGER", "INVENTORY_CONTROLLER", "OPERATOR", "FINANCE_AUDITOR",
    ]);
  });

  it("decides every enum explicitly (labelled or consciously not displayed)", () => {
    const undecided = [...enums.keys()].filter((name) => !(name in labelled) && !(name in notDisplayed));
    expect(undecided).toEqual([]);
  });

  it.each(locales)("%s has a label for every value of every displayed enum", (locale) => {
    const missing: string[] = [];
    for (const [enumName, namespace] of Object.entries(labelled)) {
      for (const value of enums.get(enumName) ?? []) {
        if (!((`${namespace}.${value}`) in flat[locale])) missing.push(`${enumName}.${value} → ${namespace}.${value}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("includes the status badges named in the product brief", () => {
    for (const badge of ["EXPECTED", "QC_PASSED", "PUTAWAY", "PICKING", "PACKED", "SHIPPED", "RMA_PENDING"]) {
      expect(flat.en[`status.${badge}`]).toBeTruthy();
    }
  });
});
