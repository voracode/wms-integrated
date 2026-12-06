import type { CSSProperties, ReactNode } from "react";

import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";

interface PageHeroProps {
  title: ReactNode;
  description?: ReactNode;
  /** Buttons or a form shown on the right (under the title on narrow screens). Place them on a dark background. */
  actions?: ReactNode;
  /** `lg` is the dashboard's greeting; `md` suits the title of a report page. */
  size?: "lg" | "md";
  className?: string;
}

/**
 * The banner at the top of a page: a dark gradient (dark in both themes, so the white lettering always has the same
 * contrast) with the logo's amber and teal nodes orbiting on two rings. It is the page's `h1`.
 */
export function PageHero({ title, description, actions, size = "md", className }: PageHeroProps) {
  const large = size === "lg";
  return (
    <header
      style={rise(0)}
      className={cn("dash-hero dash-rise relative overflow-hidden rounded-2xl px-6 text-white shadow-md sm:px-8", large ? "py-7 sm:py-9" : "py-6 sm:py-7", className)}
    >
      <div aria-hidden className="dash-hero-dots absolute inset-0" />
      {/* Two quiet rings with a node on each, the logo's data-point motif; tucked into the right edge. */}
      <div aria-hidden className="absolute top-1/2 right-24 hidden size-0 sm:block">
        <span className="absolute top-0 left-0 size-[21rem] -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-white/15" />
        <span className="absolute top-0 left-0 size-[13rem] -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/15" />
        <div className="auth-orbit" style={{ "--orbit-size": "13rem", "--orbit-start": "-40deg", "--orbit-duration": "26s" } as CSSProperties}>
          <span className="auth-orbit-node size-2.5 bg-brand-amber shadow-[0_0_16px_4px_rgba(230,140,45,0.5)]" />
        </div>
        <div className="auth-orbit" style={{ "--orbit-size": "21rem", "--orbit-start": "120deg", "--orbit-duration": "58s", "--orbit-direction": "reverse" } as CSSProperties}>
          <span className="auth-orbit-node size-2 bg-[#2bb3a0] shadow-[0_0_14px_3px_rgba(43,179,160,0.45)]" />
        </div>
      </div>

      <div className="relative flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 space-y-1.5">
          {/* The logo's navy → teal → amber sweep, as a small signature above the title. */}
          <span aria-hidden className="mb-3 block h-1 w-14 rounded-full bg-gradient-to-r from-[#8fb0e4] via-[#2bb3a0] to-brand-amber" />
          <h1 className={cn("font-semibold tracking-tight", large ? "text-3xl sm:text-4xl" : "text-2xl sm:text-3xl")}>{title}</h1>
          {description && <p className={cn("max-w-2xl text-white/75", large ? "text-sm sm:text-base" : "text-sm")}>{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
