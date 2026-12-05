import { ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { Button } from "@/components/ui/button";
import { requireSession } from "@/lib/rbac/guards";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth");
  return { title: t("forbiddenTitle") };
}

/** Shown when the proxy or a page guard refuses a signed-in user. */
export default async function ForbiddenPage() {
  await requireSession();
  const t = await getTranslations("auth");

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-destructive/10 text-destructive">
        <ShieldAlert className="size-7" aria-hidden />
      </span>
      <h1 className="text-2xl font-semibold tracking-tight">{t("forbiddenTitle")}</h1>
      <p className="max-w-sm text-muted-foreground">{t("forbiddenDescription")}</p>
      <Button asChild size="lg">
        <Link href="/dashboard">{t("goToDashboard")}</Link>
      </Button>
    </main>
  );
}
