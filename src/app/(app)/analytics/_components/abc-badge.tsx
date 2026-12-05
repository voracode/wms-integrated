import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

const TONE: Record<"A" | "B" | "C", Tone> = { A: "success", B: "info", C: "neutral" };

/** A class letter as a badge; the full label ("A — fast moving") is the accessible name, so colour is never the only signal. */
export function AbcBadge({ abc, className }: { abc: "A" | "B" | "C"; className?: string }) {
  const t = useTranslations("abc");
  return (
    <Badge variant="outline" title={t(abc)} className={cn("min-w-7 font-semibold", TONE_CLASSES[TONE[abc]], className)}>
      <span aria-hidden>{abc}</span>
      <span className="sr-only">{t(abc)}</span>
    </Badge>
  );
}
