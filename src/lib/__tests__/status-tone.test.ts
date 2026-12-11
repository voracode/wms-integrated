import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { isStatusKey, STATUS_KEYS_IN_GROUPS, statusTone } from "../status-tone";

const english = JSON.parse(readFileSync(path.join(process.cwd(), "messages", "en.json"), "utf8")) as {
  status: Record<string, string>;
};
const allStatuses = Object.keys(english.status);

describe("status badge tones", () => {
  it("assigns every translated status to exactly one tone group", () => {
    const counts = new Map<string, number>();
    for (const key of STATUS_KEYS_IN_GROUPS) counts.set(key, (counts.get(key) ?? 0) + 1);

    expect(allStatuses.filter((key) => !counts.has(key))).toEqual([]); // none missing
    expect([...counts].filter(([, n]) => n > 1).map(([key]) => key)).toEqual([]); // none duplicated
    expect([...counts.keys()].filter((key) => !allStatuses.includes(key))).toEqual([]); // none stale
  });

  it("maps the statuses named in the product brief to sensible tones", () => {
    expect(statusTone("EXPECTED")).toBe("warning");
    expect(statusTone("QC_PASSED")).toBe("success");
    expect(statusTone("PICKING")).toBe("progress");
    expect(statusTone("PACKED")).toBe("success");
    expect(statusTone("SHIPPED")).toBe("info");
    expect(statusTone("RMA_PENDING")).toBe("warning");
    expect(statusTone("QC_DAMAGED")).toBe("danger");
    expect(statusTone("DEAD")).toBe("danger");
  });

  it("renders unknown values neutrally instead of throwing", () => {
    expect(statusTone("SOMETHING_NEW")).toBe("neutral");
    expect(isStatusKey("SOMETHING_NEW")).toBe(false);
    expect(isStatusKey("SHIPPED")).toBe(true);
  });
});
