import { ArrowRight, Ban, CheckCircle2 } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { currentActor } from "@/lib/actions/actor";
import { planUnitMove, type MoveBlocker, type MoveKind, type MovePlan } from "@/lib/admin/unit-moves";
import { getDb } from "@/lib/db";
import { DomainError } from "@/lib/domain";
import { isUuid } from "@/lib/validation";
import { cn } from "@/lib/utils";

import { applyUnitMoveAction } from "./actions";

const BASE = "/admin/business-units";
const KINDS: MoveKind[] = ["warehouse", "sku", "supplier"];

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminUnits.move"))("title") };
}

type Raw = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/**
 * Move master data that started in the default unit to the unit it belongs to: pick what, pick where, look at the plan
 * (what comes along, what is dropped, what blocks it), then confirm.
 */
export default async function MoveToUnitPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const actor = await currentActor("settings.manage");
  if (!(actor.allBusinessUnits ?? actor.allWarehouses)) redirect(BASE);
  const [raw, t, tc] = await Promise.all([searchParams, getTranslations("adminUnits.move"), getTranslations("common")]);
  const kind: MoveKind = KINDS.includes(one(raw.kind) as MoveKind) ? (one(raw.kind) as MoveKind) : "warehouse";
  const db = getDb();

  const units = await db.businessUnit.findMany({ orderBy: [{ isDefault: "desc" }, { code: "asc" }], select: { id: true, code: true, name: true, isActive: true } });
  const fromUnit = isUuid(one(raw.from)) ? one(raw.from) : (units[0]?.id ?? "");
  const toUnit = isUuid(one(raw.to)) ? one(raw.to) : "";
  const unitCode = new Map(units.map((u) => [u.id, u.code]));

  const choices =
    kind === "warehouse"
      ? await db.warehouse.findMany({ where: { businessUnitId: fromUnit }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } })
      : kind === "supplier"
        ? await db.supplier.findMany({ where: { businessUnitId: fromUnit }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true }, take: 500 })
        : [];

  // The item: chosen from the list (warehouse, supplier) or typed by code (SKU).
  let itemId = isUuid(one(raw.item)) ? one(raw.item) : "";
  const skuCode = one(raw.code).trim().toUpperCase();
  let lookupFailed = false;
  if (kind === "sku" && skuCode) {
    const sku = await db.sku.findUnique({ where: { businessUnitId_code: { businessUnitId: fromUnit, code: skuCode } }, select: { id: true } });
    itemId = sku?.id ?? "";
    lookupFailed = !sku;
  }

  let plan: MovePlan | null = null;
  if (itemId && toUnit) {
    try {
      plan = await planUnitMove(actor, kind, itemId, toUnit);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }

  const blocker = (b: MoveBlocker) => {
    switch (b.code) {
      case "openDocuments":
        return t("blockers.openDocuments", { count: b.count });
      case "skuStockedElsewhere":
        return t("blockers.skuStockedElsewhere", { sku: b.sku, warehouse: b.warehouse });
      case "skuHasStock":
        return t("blockers.skuHasStock", { warehouses: b.warehouses });
      case "codeTaken":
        return t("blockers.codeTaken", { code: b.sku });
      case "barcodeTaken":
        return t("blockers.barcodeTaken", { barcode: b.barcode });
      case "categoryOfOtherUnit":
        return t("blockers.categoryOfOtherUnit", { sku: b.sku, category: b.category });
      default:
        return t(`blockers.${b.code}`);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHero title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      <nav aria-label={t("kindLabel")} className="flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <Link
            key={k}
            href={`${BASE}/move?kind=${k}`}
            aria-current={k === kind ? "page" : undefined}
            className={cn(
              "rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors",
              k === kind ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
            )}
          >
            {t(`kinds.${k}`)}
          </Link>
        ))}
      </nav>

      <Card>
        <CardHeader>
          <CardTitle>{t(`rules.${kind}.title`)}</CardTitle>
          <CardDescription>{t(`rules.${kind}.text`)}</CardDescription>
        </CardHeader>
        <CardContent>
          <form method="get" className="grid gap-4 sm:grid-cols-[1fr_1.4fr_auto_1fr_auto] sm:items-end">
            <input type="hidden" name="kind" value={kind} />
            <div className="space-y-1.5">
              <Label htmlFor="move-from">{t("fromUnit")}</Label>
              <NativeSelect id="move-from" name="from" defaultValue={fromUnit}>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} — {u.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="move-item">{t(`item.${kind}`)}</Label>
              {kind === "sku" ? (
                <Input id="move-item" name="code" defaultValue={skuCode} placeholder={t("skuCodePlaceholder")} className="font-mono" autoComplete="off" />
              ) : (
                <NativeSelect id="move-item" name="item" defaultValue={itemId}>
                  <option value="">{t("choose")}</option>
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </div>
            <ArrowRight className="mb-2.5 hidden size-4 text-muted-foreground sm:block" aria-hidden />
            <div className="space-y-1.5">
              <Label htmlFor="move-to">{t("toUnit")}</Label>
              <NativeSelect id="move-to" name="to" defaultValue={toUnit}>
                <option value="">{t("choose")}</option>
                {units
                  .filter((u) => u.isActive)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} — {u.name}
                    </option>
                  ))}
              </NativeSelect>
            </div>
            <Button type="submit" variant="secondary">
              {t("check")}
            </Button>
          </form>
          {kind !== "sku" && choices.length === 0 && <p className="mt-3 text-sm text-muted-foreground">{t("nothingInUnit")}</p>}
          {lookupFailed && <p className="mt-3 text-sm text-destructive">{t("skuNotFound", { code: skuCode })}</p>}
        </CardContent>
      </Card>

      {plan && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              {plan.label}
              <span className="font-mono text-sm text-muted-foreground">
                {plan.fromUnit.code} → {plan.toUnit.code}
              </span>
            </CardTitle>
            <CardDescription>{plan.blockers.length > 0 ? t("blocked") : t("ready")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {plan.blockers.length > 0 && (
              <ul className="space-y-1.5">
                {plan.blockers.map((b, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm text-destructive">
                    <Ban className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {blocker(b)}
                  </li>
                ))}
              </ul>
            )}

            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              {plan.kind !== "supplier" && (
                <div>
                  <dt className="text-muted-foreground">{t("plan.skus", { count: plan.skus.length })}</dt>
                  <dd className="mt-1 font-mono text-xs">{plan.skus.length > 0 ? plan.skus.map((s) => s.code).join(", ") : "—"}</dd>
                </div>
              )}
              {plan.brandsCreated.length > 0 && (
                <div>
                  <dt className="text-muted-foreground">{t("plan.brandsCreated")}</dt>
                  <dd className="mt-1">{plan.brandsCreated.join(", ")}</dd>
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">{t("plan.dropped")}</dt>
                <dd className="mt-1">
                  {t("plan.droppedValues", { suppliers: plan.supplierLinksDropped, listings: plan.listingsDropped, settings: plan.settingsDropped })}
                </dd>
              </div>
              {plan.usersGranted.length > 0 && (
                <div>
                  <dt className="text-muted-foreground">{t("plan.usersGranted", { unit: unitCode.get(plan.toUnit.id) ?? "" })}</dt>
                  <dd className="mt-1">{plan.usersGranted.join(", ")}</dd>
                </div>
              )}
            </dl>
            <p className="text-xs text-muted-foreground">{t("historyStays")}</p>

            {plan.blockers.length === 0 && (
              <form action={applyUnitMoveAction} className="flex items-center gap-3">
                <input type="hidden" name="kind" value={plan.kind} />
                <input type="hidden" name="id" value={plan.id} />
                <input type="hidden" name="to" value={plan.toUnit.id} />
                <Button type="submit">
                  <CheckCircle2 aria-hidden />
                  {t("confirm", { unit: plan.toUnit.code })}
                </Button>
                <Link href={`${BASE}/move?kind=${kind}`} className="text-sm text-muted-foreground hover:underline">
                  {tc("cancel")}
                </Link>
              </form>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
