import { ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHero } from "@/components/layout/page-hero";
import { Card, CardContent } from "@/components/ui/card";
import { requireSession } from "@/lib/rbac/guards";

import { changePasswordAction } from "./actions";
import { PasswordForm } from "./password-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("account"))("passwordTitle") };
}

/**
 * Open to every signed-in user, including one whose password was set by an administrator and must be replaced before
 * anything else works (proxy.ts sends such a user here, and only here). It needs a session, not a permission.
 */
export default async function PasswordPage() {
  const session = await requireSession();
  const t = await getTranslations("account");

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHero title={t("passwordTitle")} description={t("passwordDescription")} />

      {session.user.mustChangePassword && (
        <div role="status" className="dash-rise flex max-w-xl items-start gap-3 rounded-lg border border-warning/35 bg-warning/10 px-4 py-3 text-warning [--i:1]">
          <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
          <div className="space-y-1">
            <p className="font-semibold">{t("mustChangeTitle")}</p>
            <p className="text-sm">{t("mustChangeBody")}</p>
          </div>
        </div>
      )}

      {/* The form stays narrow for readability; the banner above spans the full width of the page. */}
      <Card className="dash-rise max-w-xl [--i:2]">
        <CardContent>
          <PasswordForm action={changePasswordAction} email={session.user.email ?? ""} />
        </CardContent>
      </Card>
    </div>
  );
}
