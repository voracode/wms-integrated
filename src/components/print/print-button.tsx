"use client";

import { Printer } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Opens the browser's print dialog; the page's own print stylesheet reduces the page to the document. */
export function PrintButton({ label }: { label: string }) {
  return (
    <Button type="button" size="lg" className="h-12 min-w-40" onClick={() => window.print()}>
      <Printer className="size-5" aria-hidden />
      {label}
    </Button>
  );
}
