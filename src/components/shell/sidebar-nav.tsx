"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { findNavItem, type NavSection } from "@/lib/navigation";
import { cn } from "@/lib/utils";

import { NAV_ICONS } from "./nav-icons";

interface SidebarNavProps {
  sections: NavSection[];
  /** Icon-only rail (desktop collapsed state). */
  collapsed?: boolean;
  /** Called after a link is chosen, e.g. to close the mobile drawer. */
  onNavigate?: () => void;
}

export function SidebarNav({ sections, collapsed = false, onNavigate }: SidebarNavProps) {
  const t = useTranslations("nav");
  const tShell = useTranslations("shell");
  const pathname = usePathname();
  // Highlight only the most specific entry: /inventory/ledger must not also light up /inventory.
  const activeHref = findNavItem(pathname)?.href;

  return (
    <nav aria-label={tShell("mainNavigation")} className="flex flex-col gap-5 px-2 py-3">
      {sections.map((section) => (
        <div key={section.group} className="flex flex-col gap-0.5">
          {collapsed ? (
            <div className="mx-3 mb-1 h-px bg-sidebar-border first:hidden" aria-hidden />
          ) : (
            <h2 className="px-3 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {t(`groups.${section.group}`)}
            </h2>
          )}

          {section.items.map((item) => {
            const Icon = NAV_ICONS[item.icon];
            const active = item.href === activeHref;
            const label = t(item.label);

            const link = (
              <Link
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                aria-label={collapsed ? label : undefined}
                className={cn(
                  // min-h-11 keeps a 44px touch target for tablet / handheld operators.
                  "group relative flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors",
                  // The active entry carries a teal marker, echoing the logo's data node.
                  active && "before:absolute before:inset-y-2 before:-left-2 before:w-[3px] before:rounded-full before:bg-brand-teal",
                  "outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring lg:min-h-9",
                  collapsed && "justify-center px-0",
                  active
                    ? "bg-sidebar-primary/10 text-sidebar-primary"
                    : "text-sidebar-foreground/75 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                )}
              >
                <Icon className={cn("size-[18px] shrink-0", active && "text-sidebar-primary")} aria-hidden />
                {!collapsed && <span className="truncate">{label}</span>}
              </Link>
            );

            return collapsed ? (
              <Tooltip key={item.href}>
                <TooltipTrigger asChild>{link}</TooltipTrigger>
                <TooltipContent side="right">{label}</TooltipContent>
              </Tooltip>
            ) : (
              <div key={item.href}>{link}</div>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
