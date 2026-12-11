import { Copy, Link2, Unlink } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import type { SkuInOtherUnit } from "@/lib/master-data/sku-units";

import { copySkuToUnitAction, linkSkuToUnitAction, unlinkSkuAction } from "./actions";

/**
 * The same article in the other units: linked (used by inter-unit transfers and requests), matched by code, or missing
 * (copy it there, or link it to a SKU with another code).
 */
export async function UnitLinksCard({ skuId, rows, canManage }: { skuId: string; rows: SkuInOtherUnit[]; canManage: boolean }) {
  const t = await getTranslations("skus.units");
  if (rows.length === 0) return null;

  return (
    <Card id="units">
      <CardHeader>
        <CardTitle className="text-base">{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {rows.map(({ unit, sku }) => (
            <li key={unit.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <span className="w-40 shrink-0">
                <span className="block font-mono text-sm font-medium">{unit.code}</span>
                <span className="block truncate text-xs text-muted-foreground">{unit.name}</span>
              </span>
              <span className="min-w-0 flex-1">
                {sku ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <Link href={`/master-data/skus/${sku.id}`} className="font-mono text-sm text-primary hover:underline">
                      {sku.code}
                    </Link>
                    <span className="truncate text-sm text-muted-foreground">{sku.name}</span>
                    <Badge variant="outline">{sku.linked ? t("linked") : t("sameCode")}</Badge>
                    {sku.status !== "ACTIVE" && <StatusBadge status={sku.status} />}
                  </span>
                ) : (
                  <span className="text-sm text-muted-foreground">{t("missing")}</span>
                )}
              </span>
              {canManage && (
                <span className="flex flex-wrap items-center gap-2">
                  {!sku && (
                    <form action={copySkuToUnitAction}>
                      <input type="hidden" name="skuId" value={skuId} />
                      <input type="hidden" name="unitId" value={unit.id} />
                      <Button type="submit" size="sm" variant="secondary">
                        <Copy aria-hidden />
                        {t("copy", { unit: unit.code })}
                      </Button>
                    </form>
                  )}
                  {sku?.linked ? (
                    <form action={unlinkSkuAction}>
                      <input type="hidden" name="skuId" value={skuId} />
                      <input type="hidden" name="unitId" value={unit.id} />
                      <Button type="submit" size="sm" variant="ghost">
                        <Unlink aria-hidden />
                        {t("unlink")}
                      </Button>
                    </form>
                  ) : (
                    <form action={linkSkuToUnitAction} className="flex items-center gap-1.5">
                      <input type="hidden" name="skuId" value={skuId} />
                      <input type="hidden" name="unitId" value={unit.id} />
                      <Input name="code" required maxLength={40} placeholder={t("codePlaceholder")} aria-label={t("codeLabel", { unit: unit.code })} className="h-8 w-36 font-mono" />
                      <Button type="submit" size="sm" variant="outline">
                        <Link2 aria-hidden />
                        {t("link")}
                      </Button>
                    </form>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
