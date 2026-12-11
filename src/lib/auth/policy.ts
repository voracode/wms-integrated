/**
 * Sign-in policy. Pure functions only, so the rules are unit-tested without a database.
 */

/** Failed passwords in a row before the account is temporarily locked. */
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;

/**
 * How often an active session re-reads the user from the database. This bounds how
 * long a deactivated user, a changed role or a changed warehouse assignment can
 * keep working on an already-issued token.
 */
export const SESSION_REVALIDATE_MS = 5 * 60_000;

export function isLocked(lockedUntil: Date | null | undefined, now: Date = new Date()): boolean {
  return !!lockedUntil && lockedUntil.getTime() > now.getTime();
}

export interface FailureState {
  failedLoginCount: number;
  lockedUntil: Date | null;
}

/**
 * State after one more wrong password. The fifth failure locks the account and
 * resets the counter, so once the lock expires the user gets a fresh set of tries.
 */
export function nextFailureState(currentFailures: number, now: Date = new Date()): FailureState {
  const failures = currentFailures + 1;
  if (failures >= MAX_FAILED_ATTEMPTS) {
    return { failedLoginCount: 0, lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000) };
  }
  return { failedLoginCount: failures, lockedUntil: null };
}

/** True when a cached session snapshot is old enough to be re-checked. */
export function needsRevalidation(checkedAt: number | undefined, now: number = Date.now()): boolean {
  return checkedAt === undefined || now - checkedAt >= SESSION_REVALIDATE_MS;
}

/**
 * True once a token is older than the absolute lifetime, however active the user has been. A token
 * with no sign-in time (issued before this rule existed) counts as expired, so it is replaced at the
 * next sign-in instead of living forever.
 */
export function sessionExpired(authAt: number | undefined, maxAgeMs: number, now: number = Date.now()): boolean {
  return authAt === undefined || now - authAt >= maxAgeMs;
}

/** Normalise an email for lookup: trimmed and lower-cased. */
export const normaliseEmail = (email: string): string => email.trim().toLowerCase();

// ── password rules ───────────────────────────────────────────────────────────

export const PASSWORD_MIN_LENGTH = 12;
/** bcrypt only reads the first 72 bytes of a password, so a longer one would silently equal its own 72-byte prefix. */
export const PASSWORD_MAX_LENGTH = 72;

/** Passwords everybody tries first; matched after lower-casing and stripping non-alphanumerics. */
const COMMON = ["password", "passw0rd", "welcome", "qwerty", "letmein", "administrator", "changeme", "wmspassword", "warehouse", "timorleste", "dili"];

export type PasswordProblem = "tooShort" | "tooLong" | "tooSimple" | "common" | "containsIdentity" | "sameAsCurrent";

/**
 * The rule a new password must meet: 12-72 bytes (bcrypt's limit), at least three of the four kinds (lower case, upper case,
 * digit, symbol), nothing from the common-password list, and neither the user's name part of the email nor the
 * old password. Returns the first problem, or null.
 */
export function passwordProblem(password: string, context: { email?: string; current?: string } = {}): PasswordProblem | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "tooShort";
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_LENGTH) return "tooLong";
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((kind) => kind.test(password)).length;
  if (kinds < 3) return "tooSimple";
  const squashed = password.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (COMMON.some((word) => squashed.includes(word))) return "common";
  const local = context.email?.split("@")[0]?.toLowerCase().replace(/[^a-z0-9]/g, "") ?? "";
  if (local.length >= 4 && squashed.includes(local)) return "containsIdentity";
  if (context.current !== undefined && password === context.current) return "sameAsCurrent";
  return null;
}
