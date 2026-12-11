import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { AppShell, SIDEBAR_COOKIE } from "@/components/shell/app-shell";
import { navigationFor } from "@/lib/navigation";
import { requireSession } from "@/lib/rbac/guards";
import { getUnitScope } from "@/lib/unit-context";
import { getWarehouseScope } from "@/lib/warehouse-context";

/** Everything behind sign-in. proxy.ts already redirected anonymous visitors; this re-checks. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  const [units, scope, cookieStore] = await Promise.all([getUnitScope(), getWarehouseScope(), cookies()]);

  return (
    <AppShell
      sections={navigationFor(session.user.role)}
      user={{ name: session.user.name ?? session.user.email ?? "", email: session.user.email ?? "", role: session.user.role }}
      units={units.available}
      selectedUnit={units.selected}
      warehouses={scope.available}
      selectedWarehouse={scope.selected}
      initialCollapsed={cookieStore.get(SIDEBAR_COOKIE)?.value === "collapsed"}
    >
      {children}
    </AppShell>
  );
}
