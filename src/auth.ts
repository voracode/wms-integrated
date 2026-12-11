import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";

import { writeAuditSafely } from "@/lib/audit";
import { clientIpFrom } from "@/lib/client-ip";
import { authenticate, loadSessionUser, type SessionUser } from "@/lib/auth/authenticate";
import { needsRevalidation, sessionExpired } from "@/lib/auth/policy";
import { isRoleName } from "@/lib/rbac/permissions";

/**
 * Thrown from authorize(); `code` reaches the login action so it can pick a message. Only used once the
 * password was correct. A locked account is NOT reported separately: it looks like a wrong password.
 */
export class AccountDisabledError extends CredentialsSignin {
  override code = "account_disabled";
}

export const credentialsSchema = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(200),
});

const positiveSeconds = (raw: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/** Idle lifetime: the cookie is renewed while the user is active. */
const SESSION_MAX_AGE = positiveSeconds(process.env.AUTH_SESSION_MAX_AGE, 60 * 60 * 8);
/** Absolute lifetime from sign-in, so a stolen cookie cannot be kept alive forever by using it. */
const SESSION_ABSOLUTE_MAX_AGE = positiveSeconds(process.env.AUTH_SESSION_ABSOLUTE_MAX_AGE, 60 * 60 * 24);

// A guessable signing secret would let anyone forge a SUPER_ADMIN session. Refuse to start with one
// (not during `next build`, which runs without the runtime environment).
if (process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build") {
  if ((process.env.AUTH_SECRET ?? "").length < 32) {
    throw new Error("AUTH_SECRET must be set to at least 32 random characters (openssl rand -base64 32).");
  }
}

const headerOf = (request: Request | undefined, name: string) => request?.headers.get(name) ?? null;

export const { handlers, auth, signIn, signOut } = NextAuth({
  // AUTH_SECRET and AUTH_TRUST_HOST are read from the environment.
  session: { strategy: "jwt", maxAge: SESSION_MAX_AGE },
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      credentials: { email: {}, password: {} },
      async authorize(raw, request) {
        const parsed = credentialsSchema.safeParse(raw);
        if (!parsed.success) return null;

        const result = await authenticate(parsed.data.email, parsed.data.password, {
          ip: request ? clientIpFrom(request.headers) : null,
          userAgent: headerOf(request, "user-agent"),
        });

        if (result.status === "disabled") throw new AccountDisabledError();
        return result.status === "ok" ? result.user : null;
      },
    }),
  ],
  callbacks: {
    /**
     * The token is a signed snapshot of role and warehouse access. It is refreshed
     * from the database every few minutes; returning null ends the session, so a
     * deactivated user is cut off without waiting for the token to expire.
     */
    async jwt({ token, user }) {
      let snapshot: SessionUser | null | undefined = user as SessionUser | undefined;

      if (snapshot) {
        token.authAt = Date.now();
      } else {
        if (sessionExpired(token.authAt, SESSION_ABSOLUTE_MAX_AGE * 1000)) return null;
        // A token from before business units carries no unit claims: refresh it now rather than in a few minutes.
        if (!needsRevalidation(token.checkedAt) && token.businessUnitIds) return token;
        snapshot = token.uid ? await loadSessionUser(token.uid) : null;
        if (!snapshot) return null;
        // The password changed since this token was issued (reset by an administrator, or changed by the user from
        // another device): the token is dead, whoever holds it. Tokens issued before this check have no stamp and are
        // stamped once.
        if (token.credential && token.credential !== snapshot.credential) return null;
      }

      token.uid = snapshot.id;
      token.email = snapshot.email;
      token.name = snapshot.name;
      token.role = snapshot.role;
      token.locale = snapshot.locale;
      token.theme = snapshot.theme;
      token.allWarehouses = snapshot.allWarehouses;
      token.warehouseIds = snapshot.warehouseIds;
      token.allBusinessUnits = snapshot.allBusinessUnits;
      token.businessUnitIds = snapshot.businessUnitIds;
      token.defaultWarehouseId = snapshot.defaultWarehouseId;
      token.mustChangePassword = snapshot.mustChangePassword;
      token.credential = snapshot.credential;
      token.checkedAt = Date.now();
      return token;
    },
    session({ session, token }) {
      if (!token.uid || !isRoleName(token.role)) return session;
      session.user = Object.assign(session.user, {
        id: token.uid,
        role: token.role,
        locale: token.locale,
        theme: token.theme,
        allWarehouses: token.allWarehouses,
        warehouseIds: token.warehouseIds,
        allBusinessUnits: token.allBusinessUnits === true,
        businessUnitIds: token.businessUnitIds ?? [],
        defaultWarehouseId: token.defaultWarehouseId,
        mustChangePassword: token.mustChangePassword === true,
      });
      return session;
    },
  },
  events: {
    async signOut(message) {
      const token = "token" in message ? message.token : null;
      if (!token?.uid) return;
      await writeAuditSafely({
        action: "auth.logout",
        entityType: "User",
        entityId: token.uid,
        userId: token.uid,
        userEmail: token.email,
        userRole: isRoleName(token.role) ? token.role : null,
      });
    },
  },
});
