import { MapPin } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { getDb } from "@/lib/db";
import { formatQuantity } from "@/lib/format";
import { decodeReason } from "@/lib/inbound/putaway-engine";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";
import { getWarehouseScope } from "@/lib/warehouse-context";

import { startPutawayAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inbound.putaway"))("title") };
}

export default async function PutawayListPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("inbound.view");
  const raw = await searchParams;
  const [t, locale, scope] = await Promise.all([getTranslations("inbound.putaway"), getLocale(), getWarehouseScope()]);
  const canPutaway = can(session.user.role, "inbound.putaway");
  const multi = scope.ids.length > 1;

  const tasks = await getDb().putawayTask.findMany({
    where: { warehouseId: { in: scope.ids }, status: { in: ["PENDING", "IN_PROGRESS"] } },
    orderBy: [{ status: "desc" }, { createdAt: "asc" }],
    take: 200,
    include: {
      sku: { select: { code: true, name: true } },
      batch: { select: { batchNo: true, isDefault: true } },
      suggestedBin: { select: { code: true } },
      assignedTo: { select: { name: true } },
      warehouse: { select: { code: true } },
      goodsReceiptLine: { select: { goodsReceipt: { select: { grnNumber: true } } } },
    },
  });
  const reasonText = (stored: string | null) => {
    const reason = decodeReason(stored);
    if (!reason) return null;
    const key = `reasons.${reason.code}` as const;
    return t.has(key as never) ? (t as unknown as (k: string, v?: object) => string)(key, { rule: reason.ruleName ?? "" }) : stored;
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHero title={t("title")} description={t("description")} />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        {tasks.length === 0 ? (
          <EmptyState icon={MapPin} title={t("empty")} description={t("emptyHint")} />
        ) : (
          <ul className="divide-y">
            {tasks.map((task) => {
              const mine = task.assignedToId === session.user.id;
              return (
                <li key={task.id} className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="truncate text-sm">
                      <span className="font-mono font-medium">{task.sku.code}</span>
                      <span className="tabular ml-2 font-semibold">× {formatQuantity(task.qty.toString(), locale)}</span>
                      <span className="ml-2 text-muted-foreground">{task.sku.name}</span>
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {task.goodsReceiptLine?.goodsReceipt.grnNumber}
                      {multi && ` · ${task.warehouse.code}`}
                      {!task.batch.isDefault && ` · ${task.batch.batchNo}`}
                      {task.assignedTo && ` · ${task.assignedTo.name}`}
                    </p>
                  </div>
                  <StatusBadge status={task.stockStatus} />
                  <div className="text-right text-sm">
                    <p className="font-mono font-semibold">{task.suggestedBin?.code ?? t("reasons.no_location")}</p>
                    <p className="max-w-56 truncate text-xs text-muted-foreground">{reasonText(task.suggestionReason)}</p>
                  </div>
                  {canPutaway && (
                    <form action={startPutawayAction}>
                      <input type="hidden" name="taskId" value={task.id} />
                      <Button type="submit" size="sm" variant={mine ? "default" : "outline"}>
                        {task.status === "IN_PROGRESS" ? t("continue") : t("start")}
                      </Button>
                    </form>
                  )}
                  {!canPutaway && (
                    <Button asChild size="sm" variant="ghost">
                      <Link href={`/inbound/putaway/${task.id}`}>{t("view")}</Link>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
