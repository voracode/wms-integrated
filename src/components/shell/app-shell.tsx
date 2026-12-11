"use client";

import { ChevronsLeft, ChevronsRight, Menu, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type CSSProperties, type ReactNode } from "react";

import { BrandLockup } from "@/components/brand/brand-mark";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { NavSection } from "@/lib/navigation";
import type { RoleName } from "@/lib/rbac/permissions";
import { cn } from "@/lib/utils";

import { DiliClock } from "./dili-clock";
import { GlobalSearch } from "./global-search";
import { LanguageSwitcher } from "./language-switcher";
import { SidebarNav } from "./sidebar-nav";
import { ThemeToggle } from "./theme-toggle";
import { UnitSwitcher, type UnitOption } from "./unit-switcher";
import { UserMenu } from "./user-menu";
import { WarehouseSwitcher, type WarehouseOption } from "./warehouse-switcher";

export const SIDEBAR_COOKIE = "wms_sidebar";

interface AppShellProps {
  sections: NavSection[];
  user: { name: string; email: string; role: RoleName };
  units: UnitOption[];
  selectedUnit: string;
  warehouses: WarehouseOption[];
  selectedWarehouse: string;
  initialCollapsed: boolean;
  children: ReactNode;
}

/**
 * Back-office frame: collapsible left sidebar (drawer on small screens), a top
 * bar with warehouse switcher, global search, Dili clock, language, theme and
 * the user menu. Touch targets stay ≥ 44px below the lg breakpoint for tablets.
 */
export function AppShell({ sections, user, units, selectedUnit, warehouses, selectedWarehouse, initialCollapsed, children }: AppShellProps) {
  const t = useTranslations("topbar");
  const tShell = useTranslations("shell");
  const tApp = useTranslations("app");
  const tSearch = useTranslations("search");

  const [collapsed, setCollapsed] = useState(initialCollapsed);
  // The selected unit's colour marks the top bar, so whose stock is on screen is visible from across the room.
  // Group mode and units without a colour keep the plain bar.
  const accent = units.find((u) => u.id === selectedUnit)?.accentColor ?? null;
  const accentStyle = (accent ? { "--unit-accent": accent } : {}) as CSSProperties;
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    // Cookie (not localStorage) so the server renders the right width on the next load — no layout jump.
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "expanded"}; path=/; max-age=31536000; samesite=lax`;
  };

  return (
    <TooltipProvider delayDuration={150}>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {tShell("skipToContent")}
      </a>

      <div className="flex min-h-dvh">
        {/* Desktop sidebar */}
        <aside
          className={cn(
            "sticky top-0 hidden h-dvh shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground transition-[width] duration-200 lg:flex",
            collapsed ? "w-[4.25rem]" : "w-64",
          )}
        >
          <div className={cn("flex h-14 shrink-0 items-center border-b", collapsed ? "justify-center" : "px-4")}>
            <BrandLockup name={tApp("name")} compact={collapsed} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <SidebarNav sections={sections} collapsed={collapsed} />
          </div>
          <div className="shrink-0 border-t p-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  className={cn("h-9 w-full text-muted-foreground", collapsed ? "px-0" : "justify-start gap-3 px-3")}
                  onClick={toggleCollapsed}
                  aria-label={collapsed ? t("expandSidebar") : t("collapseSidebar")}
                >
                  {collapsed ? <ChevronsRight aria-hidden /> : <ChevronsLeft aria-hidden />}
                  {!collapsed && <span className="text-sm">{t("collapseSidebar")}</span>}
                </Button>
              </TooltipTrigger>
              {collapsed && <TooltipContent side="right">{t("expandSidebar")}</TooltipContent>}
            </Tooltip>
          </div>
        </aside>

        {/* Mobile / tablet navigation drawer */}
        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <SheetContent side="left" className="w-72 gap-0 p-0 sm:max-w-72">
            <SheetHeader className="h-14 justify-center border-b px-4">
              <SheetTitle className="sr-only">{tApp("name")}</SheetTitle>
              <SheetDescription className="sr-only">{tShell("mainNavigation")}</SheetDescription>
              <BrandLockup name={tApp("name")} />
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <SidebarNav sections={sections} onNavigate={() => setMenuOpen(false)} />
            </div>
          </SheetContent>
        </Sheet>

        <div className="flex min-w-0 flex-1 flex-col">
          <header
            style={accentStyle}
            className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-t-[3px] border-b border-t-[color:var(--unit-accent,transparent)] bg-background/85 px-2 backdrop-blur sm:px-4"
          >
            <Button variant="ghost" size="icon" className="size-11 lg:hidden" onClick={() => setMenuOpen(true)} aria-label={t("openMenu")}>
              <Menu aria-hidden />
            </Button>

            <UnitSwitcher units={units} selected={selectedUnit} />
            <WarehouseSwitcher warehouses={warehouses} selected={selectedWarehouse} />

            <div className="mx-auto hidden w-full max-w-xl flex-1 md:block">
              <GlobalSearch />
            </div>

            <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
              <Button variant="ghost" size="icon" className="size-11 md:hidden" onClick={() => setSearchOpen(true)} aria-label={tSearch("open")}>
                <Search aria-hidden />
              </Button>
              <DiliClock />
              <LanguageSwitcher />
              <ThemeToggle persist />
              <UserMenu name={user.name} email={user.email} role={user.role} />
            </div>
          </header>

          <main id="main" tabIndex={-1} className="min-w-0 flex-1 p-4 outline-none sm:p-6">
            {children}
          </main>
        </div>
      </div>

      {/* Small-screen search overlay */}
      <Sheet open={searchOpen} onOpenChange={setSearchOpen}>
        <SheetContent side="top" className="gap-0 p-3 pt-12">
          <SheetHeader className="sr-only">
            <SheetTitle>{tSearch("label")}</SheetTitle>
            <SheetDescription>{t("searchPlaceholder")}</SheetDescription>
          </SheetHeader>
          <GlobalSearch autoFocus onNavigate={() => setSearchOpen(false)} />
        </SheetContent>
      </Sheet>
    </TooltipProvider>
  );
}
