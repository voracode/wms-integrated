"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";

import { signOut } from "@/auth";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/rbac/guards";
import { ALL_UNITS, getAccessibleUnits, UNIT_COOKIE } from "@/lib/unit-context";
import { ALL_WAREHOUSES, getAccessibleWarehouses, WAREHOUSE_COOKIE } from "@/lib/warehouse-context";
import { isLocale, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from "@/i18n/config";

const cookieBase = {
  path: "/",
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
};

/**
 * Language switcher. Works before sign-in (cookie only) and after (also saved on
 * the user, so the choice follows them to another device).
 */
export async function setLocaleAction(locale: string): Promise<{ ok: boolean }> {
  if (!isLocale(locale)) return { ok: false };

  (await cookies()).set(LOCALE_COOKIE, locale, { ...cookieBase, maxAge: LOCALE_COOKIE_MAX_AGE });

  const session = await getSession();
  if (session) await getDb().user.update({ where: { id: session.user.id }, data: { locale } });

  revalidatePath("/", "layout");
  return { ok: true };
}

const themeSchema = z.enum(["light", "dark", "system"]);

/** Persist the theme choice on the user; the browser applies it through next-themes. */
export async function setThemeAction(theme: string): Promise<{ ok: boolean }> {
  const parsed = themeSchema.safeParse(theme);
  const session = await getSession();
  if (!parsed.success || !session) return { ok: false };

  await getDb().user.update({
    where: { id: session.user.id },
    data: { theme: parsed.data.toUpperCase() as "LIGHT" | "DARK" | "SYSTEM" },
  });
  return { ok: true };
}

/** Warehouse switcher. The value is checked against the user's real access, never trusted. */
export async function setWarehouseAction(value: string): Promise<{ ok: boolean }> {
  const session = await getSession();
  if (!session) return { ok: false };

  const available = await getAccessibleWarehouses();
  const allowed = value === ALL_WAREHOUSES ? available.length > 1 : available.some((w) => w.id === value);
  if (!allowed) return { ok: false };

  (await cookies()).set(WAREHOUSE_COOKIE, value, { ...cookieBase, httpOnly: true, maxAge: LOCALE_COOKIE_MAX_AGE });
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Business-unit switcher. The value is checked against the user's real access, never trusted. The warehouse cookie is
 * left alone: if it names a warehouse of another unit, the warehouse scope falls back to one of the new unit.
 */
export async function setUnitAction(value: string): Promise<{ ok: boolean }> {
  const session = await getSession();
  if (!session) return { ok: false };

  const available = await getAccessibleUnits();
  const allowed = value === ALL_UNITS ? available.length > 1 : available.some((u) => u.id === value);
  if (!allowed) return { ok: false };

  (await cookies()).set(UNIT_COOKIE, value, { ...cookieBase, httpOnly: true, maxAge: LOCALE_COOKIE_MAX_AGE });
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function signOutAction(): Promise<void> {
  await signOut({ redirectTo: "/login" });
}
