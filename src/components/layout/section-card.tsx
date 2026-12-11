import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * A card for a chart, list or table: a tinted icon beside the title, an optional description and, on the right, an
 * optional link or control. It rises into place with the other cards (`index` sets its turn).
 */
export function SectionCard({
  title, description, icon: Icon, action, index = 0, className, contentClassName, children,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: LucideIcon;
  action?: ReactNode;
  index?: number;
  className?: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  return (
    <Card style={rise(index)} className={cn("dash-rise gap-3 py-5 transition-shadow hover:shadow-md", className)}>
      <CardHeader className="flex flex-row items-start justify-between gap-3 px-5">
        <div className="flex min-w-0 items-start gap-3">
          {Icon && (
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-teal/12 text-brand-teal">
              <Icon className="size-[18px]" aria-hidden />
            </span>
          )}
          <div className="min-w-0 space-y-1">
            <CardTitle className="text-base">{title}</CardTitle>
            {description && <CardDescription>{description}</CardDescription>}
          </div>
        </div>
        {action}
      </CardHeader>
      <CardContent className={cn("px-5", contentClassName)}>{children}</CardContent>
    </Card>
  );
}
