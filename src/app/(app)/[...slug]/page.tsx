import { Hammer } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { findNavItem } from "@/lib/navigation";
import { requirePermission } from "@/lib/rbac/guards";

type Params = Promise<{ slug: string[] }>;

/** Next passes route segments percent-encoded; a stray "%" must not turn into a 500. */
const decodeSegment = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};
const pathOf = (slug: string[]) => `/${slug.map(decodeSegment).join("/")}`;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const item = findNavItem(pathOf((await params).slug));
  if (!item) return {};
  return { title: (await getTranslations("nav"))(item.label) };
}

/**
 * Landing page for every module whose screens are built in a later phase. The
 * route and its access rule already exist, so permissions can be verified now:
 * a role without access never gets here (proxy.ts + requirePermission).
 */
export default async function ModulePage({ params }: { params: Params }) {
  const item = findNavItem(pathOf((await params).slug));
  if (!item) notFound();

  const session = await requirePermission(item.permission);
  const [t, tNav, tRoles] = await Promise.all([getTranslations("shell.comingSoon"), getTranslations("nav"), getTranslations("roles")]);

  return (
    <div className="mx-auto max-w-2xl pt-6 sm:pt-12">
      <Card className="text-center">
        <CardHeader className="items-center gap-3">
          <span className="grid size-14 place-items-center rounded-2xl bg-accent text-accent-foreground">
            <Hammer className="size-7" aria-hidden />
          </span>
          <Badge variant="outline" className="border-warning/35 bg-warning/10 text-warning">
            {t("badge", { phase: item.phase })}
          </Badge>
          <CardTitle className="text-2xl">{tNav(item.label)}</CardTitle>
          <CardDescription className="max-w-md text-base">{t("description", { phase: item.phase })}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <p className="text-sm text-muted-foreground">{t("access", { role: tRoles(session.user.role) })}</p>
          <Button asChild>
            <Link href="/dashboard">{t("back")}</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
