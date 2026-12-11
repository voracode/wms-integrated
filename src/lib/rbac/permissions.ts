/**
 * Role-based access control — the single source of truth.
 *
 * The same matrix drives (1) the route guard in proxy.ts, (2) which sidebar
 * entries are shown, and (3) server-side checks in pages and server actions.
 * UI hiding is a convenience only; every mutation must call `assertPermission`.
 *
 * Free of Node / Prisma imports so it can run in the browser and in tests.
 */

export const ROLES = [
  "SUPER_ADMIN",
  "WAREHOUSE_MANAGER",
  "INVENTORY_CONTROLLER",
  "OPERATOR",
  "FINANCE_AUDITOR",
] as const;
export type RoleName = (typeof ROLES)[number];

const A = "SUPER_ADMIN",
  M = "WAREHOUSE_MANAGER",
  I = "INVENTORY_CONTROLLER",
  O = "OPERATOR",
  F = "FINANCE_AUDITOR";

/**
 * permission → roles that hold it.
 *
 *  SUPER_ADMIN ............ everything, across all warehouses
 *  WAREHOUSE_MANAGER ...... full operations in assigned warehouses + approvals + labor KPIs
 *  INVENTORY_CONTROLLER ... putaway, counting, transfers, batch/FEFO, QC
 *  OPERATOR ............... handheld work: receive, pick, pack, ship, return intake
 *  FINANCE_AUDITOR ........ strictly read-only: valuation, journals, audit trail
 */
export const PERMISSION_MATRIX = {
  "dashboard.view": [A, M, I, O, F],

  "masterdata.view": [A, M, I],
  "masterdata.manage": [A, M],
  "warehouses.manage": [A],

  "inbound.view": [A, M, I, O],
  "inbound.po.manage": [A, M],
  "inbound.receive": [A, M, I, O],
  "inbound.qc": [A, M, I],
  "inbound.putaway": [A, M, I, O],

  "inventory.view": [A, M, I, O, F],
  "inventory.ledger.view": [A, M, I, F],
  "inventory.batches.view": [A, M, I, F],
  "inventory.batches.manage": [A, M, I],
  "inventory.transfer.manage": [A, M, I],
  "inventory.count.manage": [A, M, I],
  "inventory.count.perform": [A, M, I, O],
  "inventory.count.approve": [A, M],
  "inventory.replenishment.view": [A, M, I, F],
  "inventory.replenishment.approve": [A, M],
  "valuation.view": [A, M, F],
  /** Group finance: settle inter-unit balances, close and reopen a unit's months. */
  "finance.manage": [A],

  "outbound.view": [A, M, I, O],
  "outbound.manage": [A, M],
  "outbound.pick": [A, M, O],
  "outbound.pack": [A, M, O],
  "outbound.ship": [A, M, O],

  "rma.view": [A, M, I, O],
  "rma.intake": [A, M, O],
  "rma.inspect": [A, M, I],
  "rma.decide": [A, M],

  "analytics.view": [A, M, I, F],
  "labor.view": [A, M],

  "integrations.monitor": [A, M],
  "integrations.manage": [A],

  "users.manage": [A],
  "audit.view": [A, M, F],
  "settings.manage": [A],
} as const satisfies Record<string, readonly RoleName[]>;

export type Permission = keyof typeof PERMISSION_MATRIX;
export const PERMISSIONS = Object.keys(PERMISSION_MATRIX) as Permission[];

/** Does this role hold the permission? Unknown roles hold nothing. */
export function can(role: string | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return (PERMISSION_MATRIX[permission] as readonly string[]).includes(role);
}

export const canAny = (role: string | null | undefined, permissions: readonly Permission[]): boolean =>
  permissions.some((permission) => can(role, permission));

/** Every permission a role holds (handy for tests and an admin "who can do what" view). */
export function permissionsOf(role: RoleName): Permission[] {
  return PERMISSIONS.filter((permission) => can(role, permission));
}

export function isRoleName(value: unknown): value is RoleName {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}
