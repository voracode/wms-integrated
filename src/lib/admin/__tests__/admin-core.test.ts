import { describe, expect, it } from "vitest";

import { passwordProblem } from "../../auth/policy";
import { definitionOf, parseSettingInput, SETTING_DEFINITIONS, settingToInput, SettingInvalid } from "../setting-definitions";

const parse = (key: string, raw: string) => parseSettingInput(definitionOf(key)!, raw);
const reason = (key: string, raw: string): string | undefined => {
  try {
    parse(key, raw);
    return undefined;
  } catch (error) {
    return error instanceof SettingInvalid ? error.reason : "other";
  }
};

describe("password rules", () => {
  it("needs 12+ characters and three kinds of character", () => {
    expect(passwordProblem("Short1!")).toBe("tooShort");
    expect(passwordProblem("alllowercaseletters")).toBe("tooSimple");
    expect(passwordProblem("lowerandUPPERonly")).toBe("tooSimple");
    expect(passwordProblem("x".repeat(70) + "A1")).toBeNull(); // exactly 72 bytes
    expect(passwordProblem("x".repeat(71) + "A1")).toBe("tooLong"); // 73: bcrypt would read only the first 72
    expect(passwordProblem("é".repeat(36) + "A1")).toBe("tooLong"); // multi-byte characters count by bytes (74)
    expect(passwordProblem("Tr1cky-Horse-Battery")).toBeNull();
    expect(passwordProblem("correct horse 7 Staple")).toBeNull();
  });

  it("refuses common words, the user's own name and the old password", () => {
    expect(passwordProblem("MyPassword-2026!")).toBe("common");
    expect(passwordProblem("P@ssw0rd-Welcome1")).toBe("common");
    expect(passwordProblem("Maria.Soares#2026x", { email: "maria.soares@wms.local" })).toBe("containsIdentity");
    expect(passwordProblem("Same-Old-Secret-9", { current: "Same-Old-Secret-9" })).toBe("sameAsCurrent");
    expect(passwordProblem("New-Secret-Value-9", { email: "ab@wms.local", current: "Old-Secret-Value-1" })).toBeNull(); // short local parts are not matched
  });
});

describe("setting definitions", () => {
  it("lists each key once", () => {
    const keys = SETTING_DEFINITIONS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(definitionOf("not.a.setting")).toBeUndefined();
  });

  it("only offers settings that something actually reads", () => {
    expect(definitionOf("stock_count.approval_threshold_usd")).toBeUndefined();
    expect(definitionOf("inventory.expiry_alert_days")).toBeUndefined();
  });

  it("accepts and normalises valid values", () => {
    expect(parse("outbound.sla.at_risk_minutes", " 90 ")).toBe(90);
    expect(parse("outbound.sla.at_risk_minutes", "1,000")).toBe(1000); // thousands separator, not a decimal comma
    expect(parse("inbound.over_receipt_tolerance_percent", "2,5")).toBe(2.5);
    expect(parse("inbound.over_receipt_tolerance_percent", "7.456")).toBe(7.46);
    expect(reason("inbound.over_receipt_tolerance_percent", "1,2,3")).toBe("notANumber");
    expect(parse("replenishment.auto_draft_enabled", "false")).toBe(false);
    expect(parse("analytics.abc.thresholds", '{"a":70,"b":90}')).toEqual({ a: 70, b: 90 });
    expect(parse("finance.gl.cogs", '{"code":" 5000 ","name":" Cost of Goods Sold "}')).toEqual({ code: "5000", name: "Cost of Goods Sold" });
  });

  it("refuses anything else, with a reason the screen can explain", () => {
    expect(reason("outbound.sla.at_risk_minutes", "")).toBe("required");
    expect(reason("outbound.sla.at_risk_minutes", "abc")).toBe("notANumber");
    expect(reason("outbound.sla.at_risk_minutes", "1e3")).toBe("notANumber");
    expect(reason("outbound.sla.at_risk_minutes", "12.5")).toBe("notInteger");
    expect(reason("outbound.sla.at_risk_minutes", "2")).toBe("outOfRange");
    expect(reason("outbound.sla.at_risk_minutes", "99999")).toBe("outOfRange");
    expect(reason("inbound.over_receipt_tolerance_percent", "-1")).toBe("outOfRange");
    // The list kind is kept for the day a list setting is wired in; exercise it with a synthetic definition.
    const list = { key: "t.list", kind: "integerList", group: "inventory", min: 1, max: 3650, fallback: [] } as const;
    expect(parseSettingInput(list, "90, 30;60 30")).toEqual([30, 60, 90]);
    expect(() => parseSettingInput(list, "")).toThrow(SettingInvalid);
    expect(() => parseSettingInput(list, "1 2 3 4 5 6 7")).toThrow(SettingInvalid);
    expect(reason("analytics.abc.thresholds", '{"a":0.04,"b":50}')).toBe("thresholdsInvalid"); // 0.04 rounds to 0
    expect(reason("analytics.abc.thresholds", '{"a":99.96,"b":100}')).toBe("thresholdsInvalid"); // both round to 100
    expect(reason("replenishment.auto_draft_enabled", "yes")).toBe("required");
    expect(reason("analytics.abc.thresholds", '{"a":95,"b":80}')).toBe("thresholdsInvalid");
    expect(reason("analytics.abc.thresholds", "not json")).toBe("thresholdsInvalid");
    expect(reason("analytics.abc.thresholds", '{"a":"80","b":95}')).toBe("thresholdsInvalid");
    expect(reason("finance.gl.cogs", '{"code":"","name":"x"}')).toBe("accountInvalid");
    expect(reason("finance.gl.cogs", '{"code":"50 00","name":"x"}')).toBe("accountInvalid");
    expect(reason("finance.gl.cogs", '{"code":"5000","name":"' + "n".repeat(81) + '"}')).toBe("accountInvalid");
  });

  it("shows stored values the way the form field takes them back", () => {
    for (const def of SETTING_DEFINITIONS) {
      const text = settingToInput(def, def.fallback);
      expect(parseSettingInput(def, text), def.key).toEqual(def.fallback);
    }
  });
});
