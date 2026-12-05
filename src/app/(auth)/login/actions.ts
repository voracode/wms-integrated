"use server";

import { AuthError, CredentialsSignin } from "next-auth";
import { redirect } from "next/navigation";

import { credentialsSchema, signIn } from "@/auth";
import { safeRedirectPath } from "@/lib/navigation";

export interface LoginState {
  /**
   * Translation key (under `auth`, `validation` or `errors`). Text is resolved in the client.
   * "unavailable" = the attempt could not be evaluated (database down, misconfiguration):
   * it must never be reported as "wrong password".
   */
  error?: "invalidCredentials" | "accountDisabled" | "validation" | "unavailable";
  /** Echoed back so a failed attempt does not wipe the email field. */
  email?: string;
}

// A locked account is deliberately absent: it is indistinguishable from a wrong password.
const ERROR_BY_CODE: Record<string, NonNullable<LoginState["error"]>> = {
  account_disabled: "accountDisabled",
};

/** Credential failures carry a `code`; any other AuthError is a system problem. */
function classify(type: string | null | undefined, code: string | null | undefined): NonNullable<LoginState["error"]> {
  if (type !== "CredentialsSignin") return "unavailable";
  return ERROR_BY_CODE[code ?? ""] ?? "invalidCredentials";
}

export async function loginAction(_previous: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim();
  const parsed = credentialsSchema.safeParse({ email, password: formData.get("password") });
  if (!parsed.success) return { error: "validation", email };

  const redirectTo = safeRedirectPath(String(formData.get("callbackUrl") ?? ""));

  let result: string;
  try {
    // Server-side signIn throws an AuthError when authorize() refuses or fails,
    // and otherwise (redirect:false) returns the URL it would have navigated to.
    result = String(await signIn("credentials", { ...parsed.data, redirect: false, redirectTo }));
  } catch (error) {
    if (error instanceof CredentialsSignin) return { error: classify("CredentialsSignin", error.code), email };
    if (error instanceof AuthError) return { error: "unavailable", email };
    throw error;
  }

  const outcome = new URL(result, "http://localhost").searchParams;
  if (outcome.get("error")) return { error: classify(outcome.get("error"), outcome.get("code")), email };

  redirect(redirectTo);
}
