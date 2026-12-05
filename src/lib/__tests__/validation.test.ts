import { describe, expect, it } from "vitest";
import { z } from "zod";

import { formValues, parseForm, uniqueViolation } from "../form-state";
import {
  checkbox,
  code,
  dateOnly,
  decimal,
  fieldErrors,
  num,
  oneOf,
  optionalDateOnly,
  optionalEmail,
  optionalNum,
  optionalText,
  optionalUuid,
  splitErrorCode,
  text,
} from "../validation";

const run = <S extends z.ZodType>(schema: S, value: unknown) => schema.safeParse(value);
const message = (schema: z.ZodType, value: unknown) => {
  const result = schema.safeParse(value);
  return result.success ? null : result.error.issues[0]?.message;
};

describe("text helpers", () => {
  it("trims, requires and limits", () => {
    expect(run(text(5), "  abc ").data).toBe("abc");
    expect(message(text(5), "   ")).toBe("required");
    expect(message(text(5), "abcdef")).toBe("maxLength:5");
  });

  it("turns empty optional text into null", () => {
    expect(run(optionalText(5), "  ").data).toBeNull();
    expect(run(optionalText(5), " ok ").data).toBe("ok");
    expect(message(optionalText(3), "abcd")).toBe("maxLength:3");
  });

  it("normalises codes to upper case and rejects odd characters", () => {
    expect(run(code(), " sku-001/a ").data).toBe("SKU-001/A");
    expect(message(code(), "has space")).toBe("invalidCode");
    expect(message(code(), "-leading")).toBe("invalidCode");
    expect(message(code(4), "ABCDE")).toBe("maxLength:4");
  });

  it("validates optional emails", () => {
    expect(run(optionalEmail, "").data).toBeNull();
    expect(run(optionalEmail, " A@B.CO ").data).toBe("a@b.co");
    expect(message(optionalEmail, "nope")).toBe("invalidEmail");
  });
});

describe("numbers", () => {
  it("parses with comma or dot decimals", () => {
    expect(run(num(), "12,5").data).toBe(12.5);
    expect(run(num(), " 7 ").data).toBe(7);
  });

  it("enforces integer, min, exclusive min and max with translatable codes", () => {
    expect(message(num({ int: true }), "1.5")).toBe("integer");
    expect(message(num({ min: 0, exclusiveMin: true }), "0")).toBe("positiveNumber");
    expect(message(num({ min: 0 }), "-1")).toBe("nonNegativeNumber");
    expect(message(num({ min: 5 }), "4")).toBe("tooSmall:5");
    expect(message(num({ max: 10 }), "11")).toBe("tooLarge:10");
    expect(message(num(), "abc")).toBe("invalidNumber");
    expect(message(num(), "")).toBe("required");
  });

  it("allows an empty optional number as null", () => {
    expect(run(optionalNum({ min: 0 }), "").data).toBeNull();
    expect(run(optionalNum({ min: 0 }), "3").data).toBe(3);
    expect(message(optionalNum({ min: 0 }), "-3")).toBe("nonNegativeNumber");
  });

  it("keeps money as an exact decimal string", () => {
    expect(run(decimal(4), "12,3456").data).toBe("12.3456");
    expect(run(decimal(2), "0.10").data).toBe("0.10");
    expect(message(decimal(2), "1.234")).toBe("invalidNumber");
    expect(message(decimal(2), "-1")).toBe("invalidNumber");
    expect(message(decimal(2, { max: 100 }), "101")).toBe("tooLarge:100");
  });
});

describe("dates, enums, checkboxes, ids", () => {
  it("parses date-only values", () => {
    expect(run(dateOnly, "2026-12-05").data?.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(message(dateOnly, "2026-02-31")).toBe("invalidDate");
    expect(run(optionalDateOnly, "").data).toBeNull();
    expect(message(optionalDateOnly, "garbage")).toBe("invalidDate");
  });

  it("accepts only listed enum values", () => {
    const schema = oneOf(["A", "B"]);
    expect(run(schema, "A").data).toBe("A");
    expect(message(schema, "C")).toBe("invalidValue");
  });

  it("treats a missing checkbox as false", () => {
    expect(run(checkbox, undefined).data).toBe(false);
    expect(run(checkbox, "on").data).toBe(true);
    expect(run(checkbox, "off").data).toBe(false);
  });

  it("allows an empty optional uuid", () => {
    expect(run(optionalUuid, "").data).toBeNull();
    expect(message(optionalUuid, "not-a-uuid")).toBe("invalidValue");
  });
});

describe("error mapping", () => {
  const schema = z.object({ name: text(3), qty: num({ min: 0, exclusiveMin: true }), kind: oneOf(["X"]) });

  it("maps each field to a single translation code", () => {
    const result = schema.safeParse({ name: "toolong", qty: "0", kind: "Y" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(fieldErrors(result.error)).toEqual({ name: "maxLength:3", qty: "positiveNumber", kind: "invalidValue" });
    }
  });

  it("reports a missing key as required, never as zod's English text", () => {
    const result = schema.safeParse({});
    if (!result.success) {
      const errors = fieldErrors(result.error);
      expect(errors.name).toBe("required");
      expect(Object.values(errors).every((code) => /^[a-zA-Z]+(:[\d.]+)?$/.test(code))).toBe(true);
    }
  });

  it("splits a code into message key and ICU argument", () => {
    expect(splitErrorCode("maxLength:80")).toEqual({ key: "maxLength", values: { max: 80 } });
    expect(splitErrorCode("tooSmall:5")).toEqual({ key: "tooSmall", values: { min: 5 } });
    expect(splitErrorCode("required")).toEqual({ key: "required", values: {} });
  });

  it("parseForm returns either data or a ready FormState that echoes the input", () => {
    const ok = parseForm(schema, { name: "ab", qty: "2", kind: "X" });
    expect(ok.ok && ok.data).toEqual({ name: "ab", qty: 2, kind: "X" });

    const bad = parseForm(schema, { name: "", qty: "2", kind: "X" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.state.status).toBe("error");
      expect(bad.state.fieldErrors).toEqual({ name: "required" });
      expect(bad.state.values).toEqual({ name: "", qty: "2", kind: "X" });
    }
  });
});

describe("form helpers", () => {
  it("collects string entries and drops Next.js internals", () => {
    const fd = new FormData();
    fd.set("name", "x");
    fd.set("$ACTION_ID_abc", "1");
    expect(formValues(fd)).toEqual({ name: "x" });
  });

  it("recognises unique violations in both Prisma shapes", () => {
    expect(uniqueViolation({ code: "P2002", meta: { target: ["code"] } })).toEqual(["code"]);
    expect(uniqueViolation({ code: "P2002", meta: { target: "skus_code_key" } })).toEqual(["skus_code_key"]);
    expect(uniqueViolation({ code: "P2002", meta: { driverAdapterError: { cause: { constraint: { fields: ["barcode"] } } } } })).toEqual(["barcode"]);
    expect(uniqueViolation({ code: "P2025" })).toBeNull();
    expect(uniqueViolation(null)).toBeNull();
  });
});
