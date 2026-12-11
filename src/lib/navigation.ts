import type en from "../../messages/en.json";

import { can, type Permission } from "./rbac/permissions";

/**
 * The application's route map. Each entry is simultaneously a sidebar item and
 * an access rule: a request path is protected by the permission of the most
 * specific entry that is a prefix of it (so /inventory/ledger/123 needs
 * `inventory.ledger.view`).
 */

type NavMessages = typeof en.nav;
export type NavGroupKey = keyof NavMessages["groups"];
export type NavLabelKey = Exclude<keyof NavMessages, "groups">;

/** Icon names are strings so the server can pass nav data to client components. */
export type NavIconName =
  | "dashboard" | "purchaseOrders" | "receiving" | "putaway" | "stock" | "ledger" | "batches"
  | "transfers" | "counts" | "replenishment" | "valuation" | "orders" | "picking" | "packing"
  | "shipping" | "manifests" | "returns" | "analytics" | "labor" | "abc" | "integrations"
  | "keys" | "webhooks" | "deliveries" | "deadLetter" | "warehouses" | "bins" | "skus"
  | "suppliers" | "couriers" | "channels" | "users" | "businessUnits" | "audit" | "settings"
  | "interUnit" | "periods" | "reports" | "financeOverview";

export interface NavItem {
  href: string;
  label: NavLabelKey;
  icon: NavIconName;
  group: NavGroupKey;
  permission: Permission;
  /** Build phase in which the screen is delivered (shown on the placeholder page). */
  phase: number;
}

export const NAV_GROUP_ORDER: NavGroupKey[] = [
  "overview", "inbound", "inventory", "outbound", "returns", "analytics", "finance", "integrations", "masterData", "administration",
];

export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/dashboard", label: "dashboard", icon: "dashboard", group: "overview", permission: "dashboard.view", phase: 2 },

  { href: "/inbound/purchase-orders", label: "purchaseOrders", icon: "purchaseOrders", group: "inbound", permission: "inbound.view", phase: 3 },
  { href: "/inbound/receiving", label: "receiving", icon: "receiving", group: "inbound", permission: "inbound.receive", phase: 3 },
  { href: "/inbound/putaway", label: "putaway", icon: "putaway", group: "inbound", permission: "inbound.putaway", phase: 3 },

  { href: "/inventory", label: "inventoryOverview", icon: "stock", group: "inventory", permission: "inventory.view", phase: 4 },
  { href: "/inventory/ledger", label: "stockLedger", icon: "ledger", group: "inventory", permission: "inventory.ledger.view", phase: 4 },
  { href: "/inventory/batches", label: "batchesExpiry", icon: "batches", group: "inventory", permission: "inventory.batches.view", phase: 4 },
  { href: "/inventory/transfers", label: "transfers", icon: "transfers", group: "inventory", permission: "inventory.transfer.manage", phase: 4 },
  { href: "/inventory/cycle-counts", label: "cycleCounts", icon: "counts", group: "inventory", permission: "inventory.count.perform", phase: 4 },
  { href: "/inventory/replenishment", label: "replenishment", icon: "replenishment", group: "inventory", permission: "inventory.replenishment.view", phase: 4 },
  { href: "/inventory/valuation", label: "valuation", icon: "valuation", group: "inventory", permission: "valuation.view", phase: 4 },

  { href: "/outbound/orders", label: "salesOrders", icon: "orders", group: "outbound", permission: "outbound.view", phase: 5 },
  { href: "/outbound/picking", label: "picking", icon: "picking", group: "outbound", permission: "outbound.pick", phase: 5 },
  { href: "/outbound/packing", label: "packing", icon: "packing", group: "outbound", permission: "outbound.pack", phase: 5 },
  { href: "/outbound/shipping", label: "shipping", icon: "shipping", group: "outbound", permission: "outbound.ship", phase: 5 },
  { href: "/outbound/manifests", label: "manifests", icon: "manifests", group: "outbound", permission: "outbound.ship", phase: 5 },

  { href: "/returns", label: "returnsRma", icon: "returns", group: "returns", permission: "rma.view", phase: 5 },

  { href: "/analytics", label: "analyticsOverview", icon: "analytics", group: "analytics", permission: "analytics.view", phase: 7 },
  { href: "/analytics/labor", label: "laborKpis", icon: "labor", group: "analytics", permission: "labor.view", phase: 7 },
  { href: "/analytics/abc", label: "abcAnalysis", icon: "abc", group: "analytics", permission: "analytics.view", phase: 7 },

  { href: "/finance/overview", label: "financeOverview", icon: "financeOverview", group: "finance", permission: "valuation.view", phase: 9 },
  { href: "/finance/inter-unit", label: "interUnitBalances", icon: "interUnit", group: "finance", permission: "valuation.view", phase: 9 },
  { href: "/finance/periods", label: "periodClose", icon: "periods", group: "finance", permission: "valuation.view", phase: 9 },
  { href: "/finance/reports", label: "unitReports", icon: "reports", group: "finance", permission: "analytics.view", phase: 9 },

  { href: "/integrations", label: "integrationHub", icon: "integrations", group: "integrations", permission: "integrations.monitor", phase: 6 },
  { href: "/integrations/deliveries", label: "deliveryMonitor", icon: "deliveries", group: "integrations", permission: "integrations.monitor", phase: 6 },
  { href: "/integrations/dead-letter", label: "deadLetterQueue", icon: "deadLetter", group: "integrations", permission: "integrations.monitor", phase: 6 },
  { href: "/integrations/api-keys", label: "apiKeys", icon: "keys", group: "integrations", permission: "integrations.manage", phase: 6 },
  { href: "/integrations/webhooks", label: "webhooks", icon: "webhooks", group: "integrations", permission: "integrations.manage", phase: 6 },

  { href: "/master-data/warehouses", label: "warehouses", icon: "warehouses", group: "masterData", permission: "warehouses.manage", phase: 3 },
  { href: "/master-data/bins", label: "zonesBins", icon: "bins", group: "masterData", permission: "masterdata.view", phase: 3 },
  { href: "/master-data/skus", label: "skus", icon: "skus", group: "masterData", permission: "masterdata.view", phase: 3 },
  { href: "/master-data/suppliers", label: "suppliers", icon: "suppliers", group: "masterData", permission: "masterdata.view", phase: 3 },
  { href: "/master-data/couriers", label: "couriers", icon: "couriers", group: "masterData", permission: "masterdata.view", phase: 5 },
  { href: "/master-data/channels", label: "channels", icon: "channels", group: "masterData", permission: "masterdata.view", phase: 6 },

  { href: "/admin/users", label: "users", icon: "users", group: "administration", permission: "users.manage", phase: 7 },
  { href: "/admin/business-units", label: "businessUnits", icon: "businessUnits", group: "administration", permission: "settings.manage", phase: 8 },
  { href: "/admin/audit", label: "auditTrail", icon: "audit", group: "administration", permission: "audit.view", phase: 7 },
  { href: "/admin/settings", label: "settings", icon: "settings", group: "administration", permission: "settings.manage", phase: 7 },
];

/** Longest first, so the most specific prefix wins. */
const BY_SPECIFICITY = [...NAV_ITEMS].sort((a, b) => b.href.length - a.href.length);

const isWithin = (pathname: string, href: string): boolean => pathname === href || pathname.startsWith(`${href}/`);

/** The nav entry that governs a path, or undefined for paths outside the route map. */
export function findNavItem(pathname: string): NavItem | undefined {
  return BY_SPECIFICITY.find((item) => isWithin(pathname, item.href));
}

/** Permission needed to open a path; undefined = no rule (login only). */
export function getRequiredPermission(pathname: string): Permission | undefined {
  return findNavItem(pathname)?.permission;
}

export interface NavSection {
  group: NavGroupKey;
  items: NavItem[];
}

/** Sidebar content for a role: only what it may open, in display order. */
export function navigationFor(role: string | null | undefined): NavSection[] {
  return NAV_GROUP_ORDER.map((group) => ({
    group,
    items: NAV_ITEMS.filter((item) => item.group === group && can(role, item.permission)),
  })).filter((section) => section.items.length > 0);
}

/** Paths the proxy lets through without a session. */
export const PUBLIC_PATHS = ["/login"] as const;

/** The only page open to a signed-in user whose password must be changed first. */
export const PASSWORD_CHANGE_PATH = "/account/password";

/**
 * Accept only same-site relative redirects. Rejects absolute URLs, protocol-
 * relative ("//evil.com"), backslash tricks and the login page itself.
 */
export function safeRedirectPath(candidate: unknown, fallback = "/dashboard"): string {
  // A repeated query parameter (?callbackUrl=a&callbackUrl=b) arrives as an array.
  if (typeof candidate !== "string" || !candidate) return fallback;
  if (!candidate.startsWith("/") || candidate.startsWith("//") || candidate.includes("\\")) return fallback;
  if (/[\u0000-\u001f]/.test(candidate)) return fallback;
  if (candidate === "/login" || candidate.startsWith("/login?") || candidate.startsWith("/login/")) return fallback;
  return candidate;
}
