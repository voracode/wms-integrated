import { describe, expect, it } from "vitest";

import { CODE39_PATTERNS, code39Layout, code39Runs, code39Svg, isCode39Text } from "../barcode";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";

/** Runs back to a width string: "n"/"w" for the elements and "|" for the inter-character gaps. */
function toPattern(text: string): string {
  const runs = code39Runs(text);
  let out = "";
  let element = 0;
  for (const run of runs) {
    // A narrow space that falls between two characters is a gap, not an element: elements come in nines.
    if (element === 9) {
      out += "|";
      element = 0;
      continue;
    }
    out += run.units > 1 ? "w" : "n";
    element++;
  }
  return out;
}

describe("Code 39 table", () => {
  it("covers the 43 data characters and the * delimiter", () => {
    expect(Object.keys(CODE39_PATTERNS)).toHaveLength(44);
    for (const char of ALPHABET) expect(CODE39_PATTERNS[char]).toBeDefined();
    expect(CODE39_PATTERNS["*"]).toBe("nwnnwnwnn");
  });

  it("gives every character nine elements, three of them wide", () => {
    for (const [char, pattern] of Object.entries(CODE39_PATTERNS)) {
      expect(pattern, char).toHaveLength(9);
      expect([...pattern].filter((e) => e === "w"), char).toHaveLength(3);
      expect(pattern, char).toMatch(/^[nw]{9}$/);
    }
  });

  it("follows the structure of the standard: two wide bars and one wide space, or three wide spaces", () => {
    for (const [char, pattern] of Object.entries(CODE39_PATTERNS)) {
      const wideBars = [...pattern].filter((e, index) => e === "w" && index % 2 === 0).length;
      const wideSpaces = [...pattern].filter((e, index) => e === "w" && index % 2 === 1).length;
      expect(wideBars === 2 && wideSpaces === 1 ? "ok" : wideBars === 0 && wideSpaces === 3 ? "ok" : `bad ${char}`).toBe("ok");
    }
  });

  it("uses a different pattern for every character", () => {
    expect(new Set(Object.values(CODE39_PATTERNS)).size).toBe(44);
  });
});

describe("code39Runs", () => {
  it("encodes A as *A* with narrow gaps between the characters", () => {
    // * = nwnnwnwnn, A = wnnnnwnnw, * = nwnnwnwnn, a narrow space between each pair.
    expect(toPattern("A")).toBe("nwnnwnwnn|wnnnnwnnw|nwnnwnwnn");
  });

  it("encodes a longer known string character by character", () => {
    // 1 = wnnwnnnnw, 2 = nnwwnnnnw, - = nwnnnnwnw
    expect(toPattern("12-")).toBe(["nwnnwnwnn", "wnnwnnnnw", "nnwwnnnnw", "nwnnnnwnw", "nwnnwnwnn"].join("|"));
  });

  it("alternates bars and spaces, starting and ending with a bar", () => {
    const runs = code39Runs("AWB-1");
    runs.forEach((run, index) => expect(run.bar).toBe(index % 2 === 0));
    expect(runs[0]?.bar).toBe(true);
    expect(runs.at(-1)?.bar).toBe(true);
  });

  it("measures a symbol as 15 modules per character plus one gap between characters", () => {
    // Per character: 6 narrow + 3 wide (ratio 3) = 15 modules. Three characters framed by two delimiters: 5 characters,
    // 4 gaps of 1 module.
    const total = code39Runs("ABC").reduce((sum, run) => sum + run.units, 0);
    expect(total).toBe(5 * 15 + 4);
    const ratio2 = code39Runs("ABC", 2).reduce((sum, run) => sum + run.units, 0);
    expect(ratio2).toBe(5 * 12 + 4);
  });

  it("rejects text it cannot encode", () => {
    expect(() => code39Runs("")).toThrow();
    expect(() => code39Runs("abc")).toThrow(/unsupported/);
    expect(() => code39Runs("A*B")).toThrow(/start\/stop/);
    expect(() => code39Runs("Ü")).toThrow();
    expect(() => code39Runs("AB\n")).toThrow();
    expect(() => code39Runs("A", 1)).toThrow(RangeError);
  });

  it("encodes the whole alphabet", () => {
    expect(() => code39Runs(ALPHABET)).not.toThrow();
    expect(isCode39Text(ALPHABET)).toBe(true);
    expect(isCode39Text("a")).toBe(false);
    expect(isCode39Text("*")).toBe(false);
    expect(isCode39Text("")).toBe(false);
  });
});

describe("code39Layout / code39Svg", () => {
  it("places bars after the quiet zone and counts the full width", () => {
    const layout = code39Layout("A", { moduleWidth: 2, quietZone: 10, height: 40 });
    // 3 characters x 15 modules + 2 gaps = 47 modules, plus 10 modules of quiet zone on each side.
    expect(layout.width).toBe((47 + 20) * 2);
    expect(layout.height).toBe(40);
    expect(layout.bars[0]?.x).toBe(20);
    // 5 bars per character, 3 characters.
    expect(layout.bars).toHaveLength(15);
    const last = layout.bars.at(-1);
    expect((last?.x ?? 0) + (last?.width ?? 0)).toBe(layout.width - 20);
  });

  it("never overlaps bars", () => {
    const { bars } = code39Layout("AWB-JNE-2026-0000123");
    bars.forEach((bar, index) => {
      const next = bars[index + 1];
      if (next) expect(bar.x + bar.width).toBeLessThan(next.x);
    });
  });

  it("renders an SVG with one rect per bar and the text as its label", () => {
    const svg = code39Svg("AB-12");
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('aria-label="AB-12"');
    expect(svg.match(/<rect /g)).toHaveLength(7 * 5);
    expect(svg.endsWith("</svg>")).toBe(true);
  });

  it("throws for unsupported text instead of drawing a wrong barcode", () => {
    expect(() => code39Svg("ab")).toThrow();
    expect(() => code39Svg('A"B')).toThrow();
  });
});
