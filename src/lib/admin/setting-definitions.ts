/**
 * The settings an administrator may change, with the exact rule for each value. Pure (no database), so the rules are
 * unit-tested; `settings.ts` stores whatever these functions accept and nothing else. A key that is not listed here
 * cannot be written from the screen.
 */

export type SettingKind = "boolean" | "integer" | "number" | "integerList" | "abcThresholds" | "glAccount";

export interface SettingDefinition {
  key: string;
  kind: SettingKind;
  group: "operations" | "inventory" | "integration" | "analytics" | "finance";
  min?: number;
  max?: number;
  /** Shown next to the field ("minutes", "%", "USD", "days"). */
  unit?: string;
  /** Fallback when no row exists (what the code assumes). */
  fallback: unknown;
}

export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  { key: "outbound.sla.at_risk_minutes", kind: "integer", group: "operations", min: 5, max: 1440, unit: "minutes", fallback: 120 },
  { key: "inbound.over_receipt_tolerance_percent", kind: "number", group: "operations", min: 0, max: 100, unit: "%", fallback: 5 },
  // `stock_count.approval_threshold_usd` and `inventory.expiry_alert_days` are seeded but no code reads them yet (counts
  // always go to a manager; expiry uses fixed horizons), so they are deliberately NOT editable here until they are wired in.
  { key: "replenishment.auto_draft_enabled", kind: "boolean", group: "inventory", fallback: true },
  { key: "atp.push_enabled", kind: "boolean", group: "integration", fallback: true },
  { key: "analytics.abc.thresholds", kind: "abcThresholds", group: "analytics", unit: "%", fallback: { a: 80, b: 95 } },
  { key: "finance.gl.inventory", kind: "glAccount", group: "finance", fallback: { code: "1300", name: "Inventory" } },
  { key: "finance.gl.grni", kind: "glAccount", group: "finance", fallback: { code: "2105", name: "Goods Received Not Invoiced" } },
  { key: "finance.gl.cogs", kind: "glAccount", group: "finance", fallback: { code: "5000", name: "Cost of Goods Sold" } },
  { key: "finance.gl.inventory_adjustment", kind: "glAccount", group: "finance", fallback: { code: "5900", name: "Inventory Adjustment" } },
  { key: "finance.interunit.markup_percent", kind: "number", group: "finance", min: 0, max: 200, unit: "%", fallback: 0 },
  { key: "finance.gl.intercompany_receivable", kind: "glAccount", group: "finance", fallback: { code: "1350", name: "Intercompany Receivable" } },
  { key: "finance.gl.intercompany_payable", kind: "glAccount", group: "finance", fallback: { code: "2150", name: "Intercompany Payable" } },
  { key: "finance.gl.intercompany_sales", kind: "glAccount", group: "finance", fallback: { code: "4100", name: "Intercompany Sales" } },
  { key: "finance.gl.cash", kind: "glAccount", group: "finance", fallback: { code: "1000", name: "Cash at Bank" } },
  { key: "finance.gl.inventory_in_transit", kind: "glAccount", group: "finance", fallback: { code: "1310", name: "Inventory in Transit to Stores" } },
];

export const SETTING_KEYS = SETTING_DEFINITIONS.map((d) => d.key);

export function definitionOf(key: string): SettingDefinition | undefined {
  return SETTING_DEFINITIONS.find((d) => d.key === key);
}

export class SettingInvalid extends Error {
  constructor(public readonly reason: "required" | "notANumber" | "outOfRange" | "notInteger" | "listInvalid" | "thresholdsInvalid" | "accountInvalid") {
    super(reason);
    this.name = "SettingInvalid";
  }
}

/** "1,5" is one and a half, "1,000" and "1,234,567.5" use commas for thousands; anything else with a comma is rejected. */
function normaliseNumber(text: string): string {
  if (!text.includes(",")) return text;
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) return text.replace(/,/g, "");
  if (/^-?\d+,\d{1,2}$/.test(text)) return text.replace(",", ".");
  return "x";
}

function toNumber(raw: string, def: SettingDefinition, integer: boolean): number {
  const trimmed = normaliseNumber(raw.trim());
  if (!trimmed) throw new SettingInvalid("required");
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) throw new SettingInvalid("notANumber");
  const value = Number(trimmed);
  if (!Number.isFinite(value)) throw new SettingInvalid("notANumber");
  if (integer && !Number.isInteger(value)) throw new SettingInvalid("notInteger");
  if ((def.min !== undefined && value < def.min) || (def.max !== undefined && value > def.max)) throw new SettingInvalid("outOfRange");
  return integer ? value : Math.round(value * 100) / 100;
}

/**
 * Form text → the JSON value to store. `raw` is one string for most kinds ("120", "30, 60, 90", "true") and a
 * JSON object text only for `abcThresholds` / `glAccount` (`{"a":80,"b":95}`, `{"code":"1300","name":"Inventory"}`).
 */
export function parseSettingInput(def: SettingDefinition, raw: string): unknown {
  switch (def.kind) {
    case "boolean":
      if (raw !== "true" && raw !== "false") throw new SettingInvalid("required");
      return raw === "true";
    case "integer":
      return toNumber(raw, def, true);
    case "number":
      return toNumber(raw, def, false);
    case "integerList": {
      const parts = raw.split(/[\s,;]+/).filter(Boolean);
      if (parts.length === 0 || parts.length > 6) throw new SettingInvalid("listInvalid");
      const values = parts.map((p) => toNumber(p, def, true));
      return [...new Set(values)].sort((a, b) => a - b);
    }
    case "abcThresholds": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new SettingInvalid("thresholdsInvalid");
      }
      const { a, b } = (parsed ?? {}) as { a?: unknown; b?: unknown };
      if (typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b)) throw new SettingInvalid("thresholdsInvalid");
      // Rounded first, then validated, so what is stored is exactly what was checked.
      const rounded = { a: Math.round(a * 10) / 10, b: Math.round(b * 10) / 10 };
      if (rounded.a <= 0 || rounded.a >= rounded.b || rounded.b > 100) throw new SettingInvalid("thresholdsInvalid");
      return rounded;
    }
    case "glAccount": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new SettingInvalid("accountInvalid");
      }
      const { code, name } = (parsed ?? {}) as { code?: unknown; name?: unknown };
      if (typeof code !== "string" || typeof name !== "string") throw new SettingInvalid("accountInvalid");
      const cleanCode = code.trim();
      const cleanName = name.trim();
      if (!/^[0-9A-Za-z][0-9A-Za-z.-]{0,11}$/.test(cleanCode) || cleanName.length === 0 || cleanName.length > 80 || /[\u0000-\u001f]/.test(cleanName)) throw new SettingInvalid("accountInvalid");
      return { code: cleanCode, name: cleanName };
    }
  }
}

/** The stored value as the text a form field shows. */
export function settingToInput(def: SettingDefinition, value: unknown): string {
  switch (def.kind) {
    case "boolean":
      return value === true ? "true" : "false";
    case "integerList":
      return Array.isArray(value) ? value.join(", ") : "";
    case "abcThresholds":
    case "glAccount":
      return JSON.stringify(value ?? def.fallback);
    default:
      return value === null || value === undefined ? "" : String(value);
  }
}
