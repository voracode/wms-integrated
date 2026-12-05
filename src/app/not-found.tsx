import { SearchX } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { Button } from "@/components/ui/button";

export default async function NotFound() {
  const [t, tAuth] = await Promise.all([getTranslations("shell.notFound"), getTranslations("auth")]);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-muted text-muted-foreground">
        <SearchX className="size-7" aria-hidden />
      </span>
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <p className="max-w-sm text-muted-foreground">{t("description")}</p>
      <Button asChild size="lg">
        <Link href="/dashboard">{tAuth("goToDashboard")}</Link>
      </Button>
    </main>
  );
}
