import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { getRequiredPermission, PASSWORD_CHANGE_PATH, PUBLIC_PATHS, safeRedirectPath } from "@/lib/navigation";
import { can } from "@/lib/rbac/permissions";

/**
 * Route protection (Next.js 16 "proxy", formerly middleware; runs on Node.js).
 *
 *  1. No session  → /login?callbackUrl=… (JSON 401 for API paths)
 *  2. Signed in on /login or "/" → dashboard
 *  3. Signed in but the role lacks the route's permission → /forbidden
 *
 * This is the first line of defence. Pages call requirePermission() and server
 * actions call assertPermission() again, so a proxy bypass still exposes nothing.
 */
export default auth((request) => {
  const { nextUrl } = request;
  const { pathname } = nextUrl;
  const user = request.auth?.user;
  const isPublic = (PUBLIC_PATHS as readonly string[]).includes(pathname);

  if (!user) {
    if (isPublic) return NextResponse.next();

    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const login = new URL("/login", nextUrl);
    login.searchParams.set("callbackUrl", `${pathname}${nextUrl.search}`);
    return NextResponse.redirect(login);
  }

  if (isPublic) {
    const target = safeRedirectPath(nextUrl.searchParams.get("callbackUrl"));
    return NextResponse.redirect(new URL(target, nextUrl));
  }
  // A fresh account or an administrator's reset: nothing but the password page (and sign-out) until it is changed.
  if (user.mustChangePassword && pathname !== PASSWORD_CHANGE_PATH) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "password_change_required" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.redirect(new URL(PASSWORD_CHANGE_PATH, nextUrl));
  }
  if (pathname === "/") return NextResponse.redirect(new URL("/dashboard", nextUrl));

  const required = getRequiredPermission(pathname);
  if (required && !can(user.role, required)) {
    return NextResponse.redirect(new URL("/forbidden", nextUrl));
  }
  return NextResponse.next();
});

export const config = {
  // Everything except Auth.js endpoints, the (Phase 6/7) public API surface, Next's own assets, the
  // three icon files the login page needs before anyone is signed in, and the business-unit logos in
  // public/brand (company logos, nothing private; Next's image optimizer fetches them without cookies). Prefixes end at a path boundary
  // (so "/api/authz" is NOT exempt), and there is deliberately no "any file extension" rule: a dynamic
  // route such as /master-data/skus/x.png must still be protected.
  matcher: [
    "/((?!api/auth(?:/|$)|api/health(?:/|$)|api/v1(?:/|$)|_next/static/|_next/image(?:/|$)|brand/|favicon\\.ico$|icon\\.png$|apple-icon\\.png$).*)",
  ],
};
