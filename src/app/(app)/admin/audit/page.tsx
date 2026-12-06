import { Download, ScrollText } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { currentActor } from "@/lib/actions/actor";
import { AUDIT_SOURCES, auditQuery, parseAuditFilters } from "@/lib/audit-format";
import { auditFacets, searchAudit } from "@/lib/audit-viewer";
import { DomainError } from "@/lib/domain";
import type { RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { getAccessibleWarehouses } from "@/lib/warehouse-context";

import { AuditEntry, ENTRY_GRID } from "./audit-entry";

const BASE = "/admin/audit";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("audit"))("title") };
}

const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value) || undefined;

function FilterField({ id, label, hint, children, className }: { id: string; label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className ? `space-y-1.5 ${className}` : "space-y-1.5"}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const session = await requirePermission("audit.view");
  const raw = await searchParams;
  const actor = await currentActor("audit.view");
  const filters = parseAuditFilters(raw);
  const cursor = one(raw.cursor);

  const [t, facets, warehouses] = await Promise.all([getTranslations("audit"), auditFacets(actor), getAccessibleWarehouses()]);

  let page;
  try {
    page = await searchAudit(actor, filters, cursor);
  } catch (error) {
    // A cursor from an old link or a hand-edited URL is not an error for the reader: start again from the newest entry.
    if (error instanceof DomainError && error.code === "cursorInvalid") page = await searchAudit(actor, filters);
    else throw error;
  }

  const entityTypes = [...new Set([...facets.entityTypes, ...(filters.entityType ? [filters.entityType] : [])])].sort();
  const exportHref = `${BASE}/export?${auditQuery(filters)}`;
  const olderHref = page.nextCursor ? `${BASE}?${auditQuery(filters, { cursor: page.nextCursor })}` : null;
  const newestHref = cursor ? `${BASE}?${auditQuery(filters)}` : null;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          // The banner is dark, so its button is the light secondary one.
          <Button asChild variant="secondary">
            {/* A plain link: the export is a file download, and a router prefetch must never trigger (and audit) it. */}
            <a href={exportHref} download>
              <Download aria-hidden />
              {t("exportCsv")}
            </a>
          </Button>
        }
      />
      {!session.user.allWarehouses && <p className="text-sm text-muted-foreground">{t("scopeNote")}</p>}

      <Card className="dash-rise gap-4 [--i:1]">
        <CardHeader>
          <CardTitle className="text-base">{t("filters.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          {/* A plain GET form: the filters live in the URL, so a result page can be bookmarked, shared and exported. */}
          <form method="get" action={BASE} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <FilterField id="audit-from" label={t("filters.from")}>
                <Input id="audit-from" type="date" name="from" defaultValue={filters.period.fromKey} required />
              </FilterField>
              <FilterField id="audit-to" label={t("filters.to")}>
                <Input id="audit-to" type="date" name="to" defaultValue={filters.period.toKey} required />
              </FilterField>
              <FilterField id="audit-user" label={t("filters.user")} className="lg:col-span-2">
                <Input id="audit-user" type="search" name="user" defaultValue={filters.user ?? ""} maxLength={120} placeholder={t("filters.userPlaceholder")} autoComplete="off" />
              </FilterField>
              <FilterField id="audit-action" label={t("filters.action")}>
                <Input id="audit-action" name="action" defaultValue={filters.action ?? ""} maxLength={80} placeholder={t("filters.actionPlaceholder")} list="audit-action-groups" autoComplete="off" spellCheck={false} />
                <datalist id="audit-action-groups">
                  {facets.actionGroups.map((group) => (
                    <option key={group} value={`${group}.`} />
                  ))}
                </datalist>
              </FilterField>
              <FilterField id="audit-entity-type" label={t("filters.entityType")}>
                <NativeSelect id="audit-entity-type" name="entityType" defaultValue={filters.entityType ?? ""}>
                  <option value="">{t("filters.anyType")}</option>
                  {entityTypes.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </NativeSelect>
              </FilterField>
              <FilterField id="audit-entity-id" label={t("filters.entityId")}>
                <Input id="audit-entity-id" name="entityId" defaultValue={filters.entityId ?? ""} maxLength={80} placeholder={t("filters.entityIdPlaceholder")} autoComplete="off" spellCheck={false} />
              </FilterField>
              <FilterField id="audit-source" label={t("filters.source")}>
                <NativeSelect id="audit-source" name="source" defaultValue={filters.source ?? ""}>
                  <option value="">{t("filters.anySource")}</option>
                  {AUDIT_SOURCES.map((source) => (
                    <option key={source} value={source}>
                      {t(`sources.${source}`)}
                    </option>
                  ))}
                </NativeSelect>
              </FilterField>
              <FilterField id="audit-warehouse" label={t("filters.warehouse")}>
                <NativeSelect id="audit-warehouse" name="warehouse" defaultValue={filters.warehouseId ?? ""}>
                  <option value="">{t("filters.anyWarehouse")}</option>
                  {warehouses.map((warehouse) => (
                    <option key={warehouse.id} value={warehouse.id}>
                      {warehouse.code} — {warehouse.name}
                    </option>
                  ))}
                </NativeSelect>
              </FilterField>
            </div>
            <p className="text-xs text-muted-foreground">{t("filters.periodHint")}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit">{t("filters.apply")}</Button>
              <Button asChild variant="ghost">
                <Link href={BASE}>{t("filters.reset")}</Link>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:2]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <p className="text-sm text-muted-foreground tabular" role="status">
            {t("summary", { count: page.rows.length, from: filters.period.fromKey, to: filters.period.toKey })}
          </p>
          <p className="text-xs text-muted-foreground">{t("exportHint")}</p>
        </div>

        {page.rows.length === 0 ? (
          <EmptyState icon={ScrollText} title={t("empty")} description={t("emptyHint")} />
        ) : (
          <>
            <div className={`hidden border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground ${ENTRY_GRID}`} aria-hidden>
              <span />
              <span>{t("columns.time")}</span>
              <span>{t("columns.user")}</span>
              <span>{t("columns.source")}</span>
              <span>{t("columns.action")}</span>
              <span>{t("columns.entity")}</span>
              <span>{t("columns.warehouse")}</span>
              <span>{t("columns.request")}</span>
            </div>
            <ul aria-label={t("listLabel")}>
              {page.rows.map((row) => (
                <AuditEntry key={row.id} row={row} />
              ))}
            </ul>
          </>
        )}

        {(olderHref || newestHref) && (
          <nav className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3" aria-label={`${t("older")} / ${t("newest")}`}>
            {newestHref ? (
              <Button asChild variant="ghost" size="sm">
                <Link href={newestHref}>← {t("newest")}</Link>
              </Button>
            ) : (
              <span />
            )}
            {olderHref && (
              <Button asChild variant="outline" size="sm">
                <Link href={olderHref}>{t("older")} →</Link>
              </Button>
            )}
          </nav>
        )}
      </Card>
    </div>
  );
}
