import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  findNavItem,
  getRequiredPermission,
  NAV_ITEMS,
  navigationFor,
  safeRedirectPath,
} from "../navigation";
import {
  can,
  canAny,
  isRoleName,
  PERMISSION_MATRIX,
  PERMISSIONS,
  permissionsOf,
  ROLES,
  type Permission,
  type RoleName,
} from "../rbac/permissions";

const WRITE_VERBS = [".manage", ".approve", ".perform", ".receive", ".qc", ".putaway", ".pick", ".pack", ".ship", ".intake", ".inspect", ".decide"];
const isMutating = (permission: Permission) => WRITE_VERBS.some((verb) => permission.endsWith(verb));

describe("role list", () => {
  it("matches the Prisma Role enum exactly", () => {
    const schema = readFileSync(path.join(process.cwd(), "prisma", "schema.prisma"), "utf8");
    const body = /^enum Role \{([^}]*)\}/m.exec(schema)?.[1] ?? "";
    const prismaRoles = body.split("\n").map((l) => l.trim()).filter(Boolean);
    expect([...ROLES]).toEqual(prismaRoles);
  });

  it("recognises only real roles", () => {
    expect(isRoleName("OPERATOR")).toBe(true);
    expect(isRoleName("operator")).toBe(false);
    expect(isRoleName(undefined)).toBe(false);
  });
});

describe("permission matrix", () => {
  it("gives SUPER_ADMIN every permission", () => {
    expect(permissionsOf("SUPER_ADMIN")).toEqual(PERMISSIONS);
  });

  it("only SUPER_ADMIN may manage users, integrations, settings and warehouses", () => {
    for (const permission of ["users.manage", "integrations.manage", "settings.manage", "warehouses.manage"] as const) {
      expect(PERMISSION_MATRIX[permission]).toEqual(["SUPER_ADMIN"]);
    }
  });

  it("FINANCE_AUDITOR is strictly read-only", () => {
    const mutating = permissionsOf("FINANCE_AUDITOR").filter(isMutating);
    expect(mutating).toEqual([]);
    expect(can("FINANCE_AUDITOR", "valuation.view")).toBe(true);
    expect(can("FINANCE_AUDITOR", "audit.view")).toBe(true);
    expect(can("FINANCE_AUDITOR", "inventory.ledger.view")).toBe(true);
  });

  it("OPERATOR can work the floor but never approve, administer or see finance", () => {
    for (const permission of ["inbound.receive", "outbound.pick", "outbound.pack", "outbound.ship", "rma.intake"] as const) {
      expect(can("OPERATOR", permission)).toBe(true);
    }
    for (const permission of [
      "inventory.count.approve", "rma.decide", "inventory.replenishment.approve", "valuation.view",
      "audit.view", "labor.view", "integrations.monitor", "users.manage", "masterdata.manage",
    ] as const) {
      expect(can("OPERATOR", permission)).toBe(false);
    }
  });

  it("WAREHOUSE_MANAGER holds the approvals and labor KPIs but not system administration", () => {
    for (const permission of ["inventory.count.approve", "rma.decide", "inventory.replenishment.approve", "labor.view"] as const) {
      expect(can("WAREHOUSE_MANAGER", permission)).toBe(true);
    }
    for (const permission of ["users.manage", "integrations.manage", "settings.manage", "warehouses.manage"] as const) {
      expect(can("WAREHOUSE_MANAGER", permission)).toBe(false);
    }
  });

  it("INVENTORY_CONTROLLER owns QC, putaway, counting and transfers but cannot approve counts", () => {
    for (const permission of ["inbound.qc", "inbound.putaway", "inventory.count.perform", "inventory.transfer.manage", "inventory.batches.view"] as const) {
      expect(can("INVENTORY_CONTROLLER", permission)).toBe(true);
    }
    expect(can("INVENTORY_CONTROLLER", "inventory.count.approve")).toBe(false);
  });

  it("every role can open the dashboard", () => {
    for (const role of ROLES) expect(can(role, "dashboard.view")).toBe(true);
  });

  it("denies unknown or missing roles everything", () => {
    expect(can(undefined, "dashboard.view")).toBe(false);
    expect(can(null, "dashboard.view")).toBe(false);
    expect(can("HACKER", "dashboard.view")).toBe(false);
    expect(canAny("HACKER", PERMISSIONS)).toBe(false);
  });

  it("canAny is true when at least one permission is held", () => {
    expect(canAny("OPERATOR", ["users.manage", "outbound.pick"])).toBe(true);
    expect(canAny("OPERATOR", ["users.manage", "audit.view"])).toBe(false);
  });
});

describe("route map", () => {
  it("only references permissions that exist", () => {
    for (const item of NAV_ITEMS) expect(PERMISSIONS).toContain(item.permission);
  });

  it("has unique hrefs", () => {
    const hrefs = NAV_ITEMS.map((i) => i.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("resolves the most specific entry for nested paths", () => {
    expect(getRequiredPermission("/inventory")).toBe("inventory.view");
    expect(getRequiredPermission("/inventory/ledger")).toBe("inventory.ledger.view");
    expect(getRequiredPermission("/inventory/ledger/some-id")).toBe("inventory.ledger.view");
    expect(getRequiredPermission("/integrations")).toBe("integrations.monitor");
    expect(getRequiredPermission("/integrations/api-keys")).toBe("integrations.manage");
    expect(getRequiredPermission("/outbound/orders/abc/edit")).toBe("outbound.view");
  });

  it("does not match on partial path segments", () => {
    expect(findNavItem("/inventory-secrets")).toBeUndefined();
    expect(getRequiredPermission("/dashboards")).toBeUndefined();
    expect(getRequiredPermission("/")).toBeUndefined();
  });

  it("shows each role only what it may open", () => {
    const hrefsFor = (role: RoleName) => navigationFor(role).flatMap((s) => s.items.map((i) => i.href));

    expect(hrefsFor("SUPER_ADMIN")).toHaveLength(NAV_ITEMS.length);

    const operator = hrefsFor("OPERATOR");
    expect(operator).toContain("/outbound/picking");
    expect(operator).not.toContain("/admin/users");
    expect(operator).not.toContain("/integrations");
    expect(operator).not.toContain("/inventory/valuation");

    const auditor = hrefsFor("FINANCE_AUDITOR");
    expect(auditor).toEqual(expect.arrayContaining(["/inventory/valuation", "/admin/audit", "/inventory/ledger"]));
    expect(auditor).not.toContain("/outbound/picking");
    expect(auditor).not.toContain("/inbound/receiving");

    for (const role of ROLES) expect(hrefsFor(role)).toContain("/dashboard");
  });

  it("never emits an empty section", () => {
    for (const role of ROLES) {
      for (const section of navigationFor(role)) expect(section.items.length).toBeGreaterThan(0);
    }
  });

  it("returns no navigation for an unknown role", () => {
    expect(navigationFor("HACKER")).toEqual([]);
  });
});

describe("safeRedirectPath", () => {
  it("keeps same-site relative paths, with query strings", () => {
    expect(safeRedirectPath("/inventory/ledger?sku=ABC")).toBe("/inventory/ledger?sku=ABC");
  });

  it.each([
    ["absolute URL", "https://evil.example/phish"],
    ["protocol-relative", "//evil.example"],
    ["backslash trick", "/\\evil.example"],
    ["javascript scheme", "javascript:alert(1)"],
    ["no leading slash", "dashboard"],
    ["control characters", "/ok\r\nSet-Cookie: x=1"],
    ["login loop", "/login?callbackUrl=%2Fdashboard"],
    ["empty", ""],
  ])("falls back for %s", (_label, candidate) => {
    expect(safeRedirectPath(candidate)).toBe("/dashboard");
  });

  it("falls back for null / undefined and honours a custom fallback", () => {
    expect(safeRedirectPath(null)).toBe("/dashboard");
    expect(safeRedirectPath(undefined, "/home")).toBe("/home");
  });
});
