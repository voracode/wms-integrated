"use client";

import { Printer } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

/** Opens the browser's print dialog; the page's print stylesheet reduces the page to the label itself. */
export function PrintButton() {
  const t = useTranslations("outbound.label");
  return (
    <Button type="button" size="lg" className="h-12 min-w-40" onClick={() => window.print()}>
      <Printer className="size-5" aria-hidden />
      {t("print")}
    </Button>
  );
}
