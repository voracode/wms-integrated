import Image from "next/image";

import logoDark from "@/assets/brand/logo-dark.png";
import logoLight from "@/assets/brand/logo-light.png";
import markDark from "@/assets/brand/mark-dark.png";
import markLight from "@/assets/brand/mark-light.png";
import wordmarkDark from "@/assets/brand/wordmark-dark.png";
import wordmarkLight from "@/assets/brand/wordmark-light.png";
import { cn } from "@/lib/utils";

/*
 * The WMS logo, supplied as two artworks: a navy-on-white one for light surfaces and a
 * white-on-slate one for dark surfaces. Both are always rendered and CSS shows the one
 * that matches the active theme (`.dark` on <html>), so there is no flash on first paint.
 */

/** The cube mark alone, for the collapsed sidebar and small spaces. */
export function BrandMark({ className, title }: { className?: string; title?: string }) {
  const alt = title ?? "";
  return (
    <>
      <Image src={markLight} alt={alt} priority className={cn("h-9 w-auto shrink-0 dark:hidden", className)} />
      <Image src={markDark} alt={alt} priority className={cn("hidden h-9 w-auto shrink-0 dark:block", className)} />
    </>
  );
}

/** Mark + "WMS" wordmark, for the sidebar header (the full lockup is too fine to read at this size). */
export function BrandLockup({ name, compact = false, className }: { name: string; compact?: boolean; className?: string }) {
  return (
    <span role="img" aria-label={name} className={cn("flex items-center gap-2.5", className)}>
      <BrandMark />
      {!compact && (
        <>
          <Image src={wordmarkLight} alt="" priority className="h-4 w-auto dark:hidden" />
          <Image src={wordmarkDark} alt="" priority className="hidden h-4 w-auto dark:block" />
        </>
      )}
    </span>
  );
}

/**
 * The complete logo (mark, wordmark and descriptor) for the sign-in page.
 * `variant="dark"` always uses the white-on-slate artwork, for panels that are dark in both themes.
 */
export function BrandLogo({ name, className, variant = "auto" }: { name: string; className?: string; variant?: "auto" | "dark" }) {
  if (variant === "dark") {
    return <Image src={logoDark} alt={name} priority className={cn("h-auto w-72 max-w-full", className)} />;
  }
  return (
    <>
      <Image src={logoLight} alt={name} priority className={cn("h-auto w-72 max-w-full dark:hidden", className)} />
      <Image src={logoDark} alt={name} priority className={cn("hidden h-auto w-72 max-w-full dark:block", className)} />
    </>
  );
}
