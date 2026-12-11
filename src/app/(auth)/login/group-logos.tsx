import Image from "next/image";
import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

/*
 * The companies of the Vorakai group, shown on the sign-in page. The artworks come with mixed
 * backgrounds (black, opaque white, transparent), so each sits on a card of its own colour: the
 * logo keeps its contrast whatever the page behind it. Brand names are proper nouns and are not translated.
 */

export type Company = {
  code: string;
  name: string;
  src: string;
  width: number;
  height: number;
  /** Card colour that matches the artwork's own background. */
  tile: "dark" | "light";
  /** How the artwork fills a card: square artwork with wide margins is cropped, wide artwork is padded. */
  fit: string;
};

export const PARENT: Company = { code: "VRK", name: "Vorakai", src: "/brand/vrk.png", width: 447, height: 447, tile: "dark", fit: "object-cover scale-[1.3]" };

export const UNITS: Company[] = [
  // A light cut of the logo (black backdrop removed, white tagline inked dark) so it sits on a white card like the others.
  { code: "BRD", name: "Branditall", src: "/brand/brd-white.png", width: 374, height: 175, tile: "light", fit: "object-contain px-[5%] py-[6%]" },
  { code: "LIC", name: "Licensing", src: "/brand/lic.png", width: 447, height: 447, tile: "light", fit: "object-contain scale-[1.3]" },
  { code: "TTD", name: "The Tradies", src: "/brand/ttd.webp", width: 2000, height: 354, tile: "light", fit: "object-contain px-[11%]" },
  { code: "ML", name: "Mr. Loriku", src: "/brand/ml.png", width: 1922, height: 1687, tile: "light", fit: "object-contain py-[13%]" },
];

const TILE = {
  dark: "bg-black ring-white/15",
  light: "bg-white ring-black/10 dark:ring-white/20",
};

export function CompanyTile({ company, className, sizes = "160px" }: { company: Company; className?: string; sizes?: string }) {
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden rounded-2xl shadow-lg ring-1 shadow-black/30",
        TILE[company.tile],
        className,
      )}
    >
      <Image src={company.src} alt={company.name} width={company.width} height={company.height} sizes={sizes} loading="eager" className={cn("size-full", company.fit)} />
    </span>
  );
}

/**
 * Large screens: the unit cards rest on the outer orbit ring of the brand panel, at fixed angles
 * and upright, while the glowing nodes keep circling behind them.
 */
export function OrbitUnits({ radius, label }: { radius: string; label: string }) {
  const angles = [-60, 60, 120, -120];
  return (
    <ul aria-label={label} className="absolute inset-0">
      {UNITS.map((unit, i) => (
        <li key={unit.code} className="auth-orbit-seat" style={{ "--seat-angle": `${angles[i]}deg`, "--seat-radius": radius } as CSSProperties}>
          <figure className="flex flex-col items-center gap-2">
            <CompanyTile company={unit} className="h-[4.75rem] w-[8.5rem]" />
            <figcaption className="text-[0.65rem] font-semibold tracking-[0.2em] text-white/60 uppercase" aria-hidden>
              {unit.name}
            </figcaption>
          </figure>
        </li>
      ))}
    </ul>
  );
}

/** Small screens: the parent with its tagline, then its units as one row of cards, under the form. */
export function GroupStrip({ heading, label, tagline }: { heading: string; label: string; tagline: string }) {
  return (
    <div className="space-y-4 border-t border-border/70 pt-6 lg:hidden">
      <div className="flex items-center justify-center gap-3">
        <CompanyTile company={PARENT} sizes="48px" className="size-12 rounded-xl shadow-md" />
        <div className="space-y-0.5">
          <p className="text-[0.62rem] font-semibold tracking-[0.22em] text-brand-amber uppercase">{heading}</p>
          <p className="text-xs text-muted-foreground italic">{tagline}</p>
        </div>
      </div>
      <ul aria-label={label} className="grid grid-cols-4 gap-2">
        {UNITS.map((unit) => (
          <li key={unit.code}>
            <CompanyTile company={unit} sizes="96px" className="h-11 w-full rounded-lg shadow-sm" />
          </li>
        ))}
      </ul>
    </div>
  );
}
