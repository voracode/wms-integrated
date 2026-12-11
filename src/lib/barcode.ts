/**
 * Code 39 barcodes, generated as plain geometry or as an SVG string. No React, no DOM: the shipping label page, the
 * tests and any future export use the same encoder.
 *
 * Every character is nine elements, alternately bar and space starting with a bar, three of them wide ("w") and six
 * narrow ("n"). A narrow space separates two characters, and the whole symbol is wrapped in the start/stop character
 * `*`, which is therefore not allowed in the data itself.
 */

/** The 43 data characters plus the `*` delimiter, as bar/space width patterns (n = narrow, w = wide). */
export const CODE39_PATTERNS: Readonly<Record<string, string>> = {
  "0": "nnnwwnwnn",
  "1": "wnnwnnnnw",
  "2": "nnwwnnnnw",
  "3": "wnwwnnnnn",
  "4": "nnnwwnnnw",
  "5": "wnnwwnnnn",
  "6": "nnwwwnnnn",
  "7": "nnnwnnwnw",
  "8": "wnnwnnwnn",
  "9": "nnwwnnwnn",
  A: "wnnnnwnnw",
  B: "nnwnnwnnw",
  C: "wnwnnwnnn",
  D: "nnnnwwnnw",
  E: "wnnnwwnnn",
  F: "nnwnwwnnn",
  G: "nnnnnwwnw",
  H: "wnnnnwwnn",
  I: "nnwnnwwnn",
  J: "nnnnwwwnn",
  K: "wnnnnnnww",
  L: "nnwnnnnww",
  M: "wnwnnnnwn",
  N: "nnnnwnnww",
  O: "wnnnwnnwn",
  P: "nnwnwnnwn",
  Q: "nnnnnnwww",
  R: "wnnnnnwwn",
  S: "nnwnnnwwn",
  T: "nnnnwnwwn",
  U: "wwnnnnnnw",
  V: "nwwnnnnnw",
  W: "wwwnnnnnn",
  X: "nwnnwnnnw",
  Y: "wwnnwnnnn",
  Z: "nwwnwnnnn",
  "-": "nwnnnnwnw",
  ".": "wwnnnnwnn",
  " ": "nwwnnnwnn",
  $: "nwnwnwnnn",
  "/": "nwnwnnnwn",
  "+": "nwnnnwnwn",
  "%": "nnnwnwnwn",
  "*": "nwnnwnwnn",
};

/** The delimiter character: it frames the symbol and cannot appear in the data. */
export const CODE39_DELIMITER = "*";

/** True when every character can be encoded (upper-case letters, digits and - . space $ / + %). */
export function isCode39Text(text: string): boolean {
  if (text.length === 0) return false;
  for (const char of text) {
    if (char === CODE39_DELIMITER || !(char in CODE39_PATTERNS)) return false;
  }
  return true;
}

export interface Code39Run {
  /** True for a dark bar, false for a light space. */
  bar: boolean;
  /** Width in narrow-module units (1 for narrow, `wideRatio` for wide). */
  units: number;
}

/**
 * The symbol as alternating bar/space runs, delimiters and inter-character gaps included.
 * Throws when the text is empty or holds a character outside the Code 39 set.
 */
export function code39Runs(text: string, wideRatio = 3): Code39Run[] {
  if (!Number.isFinite(wideRatio) || wideRatio < 2 || wideRatio > 3.5) throw new RangeError("Code 39 wide:narrow ratio must be between 2 and 3.5");
  if (text.length === 0) throw new Error("Code 39: nothing to encode");
  for (const char of text) {
    if (char === CODE39_DELIMITER) throw new Error("Code 39: '*' is the start/stop character and cannot be part of the data");
    if (!(char in CODE39_PATTERNS)) throw new Error(`Code 39: unsupported character "${char}"`);
  }

  const runs: Code39Run[] = [];
  const characters = [CODE39_DELIMITER, ...text, CODE39_DELIMITER];
  characters.forEach((char, index) => {
    if (index > 0) runs.push({ bar: false, units: 1 });
    const pattern = CODE39_PATTERNS[char] as string;
    for (let element = 0; element < pattern.length; element++) {
      runs.push({ bar: element % 2 === 0, units: pattern[element] === "w" ? wideRatio : 1 });
    }
  });
  return runs;
}

export interface Code39Options {
  /** Width of a narrow module in SVG user units (default 2). */
  moduleWidth?: number;
  /** Wide:narrow ratio, 2 to 3.5 (default 3). */
  wideRatio?: number;
  /** Bar height in SVG user units (default 60). */
  height?: number;
  /** Empty margin on each side, in narrow modules (default 10, the minimum the standard asks for). */
  quietZone?: number;
}

export interface Code39Layout {
  width: number;
  height: number;
  bars: { x: number; width: number }[];
}

/** Bar positions (dark runs only) inside a box of `width` × `height`, quiet zones included. */
export function code39Layout(text: string, options: Code39Options = {}): Code39Layout {
  const moduleWidth = options.moduleWidth ?? 2;
  const height = options.height ?? 60;
  const quiet = (options.quietZone ?? 10) * moduleWidth;
  if (!(moduleWidth > 0) || !(height > 0) || quiet < 0) throw new RangeError("Code 39: module width and height must be positive");

  const bars: { x: number; width: number }[] = [];
  let x = quiet;
  for (const run of code39Runs(text, options.wideRatio ?? 3)) {
    const width = run.units * moduleWidth;
    if (run.bar) bars.push({ x, width });
    x += width;
  }
  return { width: x + quiet, height, bars };
}

const number = (value: number): string => String(Math.round(value * 1000) / 1000);

/** A standalone SVG of the barcode, drawn in `currentColor` on a transparent background. */
export function code39Svg(text: string, options: Code39Options = {}): string {
  const layout = code39Layout(text, options);
  const rects = layout.bars.map((bar) => `<rect x="${number(bar.x)}" y="0" width="${number(bar.width)}" height="${number(layout.height)}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${number(layout.width)} ${number(layout.height)}" width="${number(layout.width)}" height="${number(layout.height)}" role="img" aria-label="${text}" fill="currentColor"><title>${text}</title>${rects}</svg>`;
}
