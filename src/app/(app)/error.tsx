"use client";

import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";

/**
 * Boundary for everything behind sign-in. Server-action failures that are not
 * form errors (a permission refusal, a lost database connection) end up here
 * instead of showing a blank page. The message is generic on purpose.
 */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("errors");

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 pt-16 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-destructive/10 text-destructive">
        <TriangleAlert className="size-7" aria-hidden />
      </span>
      <h1 className="text-xl font-semibold">{t("generic")}</h1>
      {error.digest && <p className="font-mono text-xs text-muted-foreground">{error.digest}</p>}
      <Button onClick={reset}>{t("tryAgain")}</Button>
    </div>
  );
}
