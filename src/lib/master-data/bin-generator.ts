import { defaultBinBarcode } from "./warehouse-layout";

export interface GeneratorInput {
  warehouseCode: string;
  aisle: string;
  rackFrom: number;
  rackTo: number;
  levelFrom: number;
  levelTo: number;
  pickFaceLevel1: boolean;
  startSequence: number;
  sequenceStep: number;
  reverseDirection: boolean;
}

export interface GeneratedBin {
  code: string;
  barcode: string;
  aisle: string;
  rack: string;
  level: string;
  pickFace: boolean;
  pickSequence: number;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Expand "aisle A, racks 1–4, levels 1–3" into bins A-01-1 … A-04-3.
 * Pick sequence follows the walking route: racks in order (or reversed for an
 * aisle walked the other way), each rack's levels bottom to top.
 */
export function generateBins(input: GeneratorInput): GeneratedBin[] {
  const racks: number[] = [];
  for (let rack = input.rackFrom; rack <= input.rackTo; rack++) racks.push(rack);
  if (input.reverseDirection) racks.reverse();

  const bins: GeneratedBin[] = [];
  let sequence = input.startSequence;
  for (const rack of racks) {
    for (let level = input.levelFrom; level <= input.levelTo; level++) {
      const code = `${input.aisle}-${pad2(rack)}-${level}`;
      bins.push({
        code,
        barcode: defaultBinBarcode(input.warehouseCode, code),
        aisle: input.aisle,
        rack: pad2(rack),
        level: String(level),
        pickFace: input.pickFaceLevel1 && level === 1,
        pickSequence: sequence,
      });
      sequence += input.sequenceStep;
    }
  }
  return bins;
}
