"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";

import { signOut } from "@/auth";
import { changeOwnPassword } from "@/lib/admin/users";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/policy";
import { clientIpFrom } from "@/lib/client-ip";
import { DomainError, type Actor } from "@/lib/domain";
import type { FormState } from "@/lib/form-state";
import { getSession } from "@/lib/rbac/guards";
import { fieldErrors } from "@/lib/validation";

/** The passwords are never trimmed (a space is a legal character) and are bounded before they reach the hash function. */
const schema = z.object({
  currentPassword: z.string().min(1, "required").max(200, "maxLength:200"),
  newPassword: z.string().min(1, "required").max(1000, "maxLength:1000"),
  confirmPassword: z.string().min(1, "required").max(1000, "maxLength:1000"),
});

/**
 * The signed-in user replaces their own password. It deliberately does NOT go through `currentActor`: that demands a
 * permission and refuses a user whose password must be changed, and this is the one thing such a user may do.
 *
 * No state returned from here carries `values`: the form never receives a password back.
 */
export async function changePasswordAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await getSession();
  if (!session) redirect("/login");

  const parsed = schema.safeParse(Object.fromEntries([...formData.entries()].filter(([key]) => !key.startsWith("$ACTION"))));
  if (!parsed.success) return { status: "error", fieldErrors: fieldErrors(parsed.error) };
  if (parsed.data.newPassword !== parsed.data.confirmPassword) return { status: "error", fieldErrors: { confirmPassword: "mismatch" } };

  const h = await headers();
  const actor: Actor = {
    id: session.user.id,
    email: session.user.email ?? null,
    role: session.user.role,
    allWarehouses: session.user.allWarehouses,
    warehouseIds: session.user.warehouseIds,
    allBusinessUnits: session.user.allBusinessUnits,
    businessUnitIds: session.user.businessUnitIds,
    ipAddress: clientIpFrom(h),
    userAgent: h.get("user-agent"),
  };

  try {
    await changeOwnPassword(actor, parsed.data.currentPassword, parsed.data.newPassword);
  } catch (error) {
    if (error instanceof DomainError) {
      return { status: "error", message: error.code, messageParams: { min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH, ...error.params } };
    }
    throw error;
  }

  // The session ends here: the user signs in again with the new password (and a stolen session cannot outlive the change).
  await signOut({ redirectTo: "/login?changed=1" });
  return { status: "idle" };
}
