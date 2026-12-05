import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

const PRIORITY_TONE: Record<string, Tone> = { LOW: "neutral", NORMAL: "info", HIGH: "warning", URGENT: "danger" };

/** Order priority as a small outlined badge; urgent and high stand out. */
export function PriorityBadge({ priority, className }: { priority: string; className?: string }) {
  const t = useTranslations("priority");
  const known = priority === "LOW" || priority === "NORMAL" || priority === "HIGH" || priority === "URGENT";
  return (
    <Badge variant="outline" className={cn("font-medium whitespace-nowrap", TONE_CLASSES[PRIORITY_TONE[priority] ?? "neutral"], className)}>
      {known ? t(priority) : priority}
    </Badge>
  );
}
