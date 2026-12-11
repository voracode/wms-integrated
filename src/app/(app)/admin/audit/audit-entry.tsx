import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { formatDiliStamp } from "@/lib/datetime";
import type { AuditSourceFilter } from "@/lib/audit-format";
import type { AuditRow } from "@/lib/audit-viewer";
import { TONE_CLASSES, type Tone } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

/** Where the entry came from, as a badge tone (colour is never the only signal: the label is always printed). */
const SOURCE_TONE: Record<AuditSourceFilter, Tone> = { UI: "neutral", API: "info", INTEGRATION: "progress", SYSTEM: "warning" };

/**
 * The grid shared by the header and every entry, so the columns line up on wide screens (the first column is the open /
 * close arrow). Below that, an entry is two flowing lines: who did what when, then what it touched.
 */
export const ENTRY_GRID = "xl:grid xl:grid-cols-[1rem_11.5rem_minmax(0,1.3fr)_7.5rem_minmax(0,1.3fr)_minmax(0,1.5fr)_4rem_5rem] xl:items-center xl:gap-x-3";

const isSource = (value: string): value is AuditSourceFilter => value in SOURCE_TONE;

/** A stored JSON value as text. It is always rendered as a text node: never as markup. */
function pretty(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return JSON.stringify(value, null, 2);
}

function JsonBlock({ title, value }: { title: string; value: unknown }) {
  const text = pretty(value);
  if (text === null) return null;
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</p>
      <pre className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{text}</pre>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-mono text-xs break-all">{children}</dd>
    </div>
  );
}

/** One audit entry: a summary line that opens into the full before / after / metadata. */
export function AuditEntry({ row }: { row: AuditRow }) {
  const t = useTranslations("audit");
  const tRoles = useTranslations("roles");
  const source = isSource(row.source) ? row.source : "SYSTEM";
  const hasValues = [row.before, row.after, row.metadata].some((value) => value !== null && value !== undefined);

  return (
    <li className="border-b last:border-b-0">
      <details className="group">
        <summary
          className={cn(
            "flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-sm outline-none marker:hidden hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset group-open:bg-muted/40 [&::-webkit-details-marker]:hidden",
            ENTRY_GRID,
          )}
        >
          <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
          <span className="tabular font-mono text-xs">
            <span className="sr-only">{t("columns.time")}: </span>
            {formatDiliStamp(row.occurredAt)}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="sr-only">{t("columns.user")}: </span>
            <span className="min-w-0 truncate font-medium">{row.userEmail ?? t("systemUser")}</span>
            {row.userRole && (
              <Badge variant="outline" className="font-normal text-muted-foreground">
                {tRoles(row.userRole)}
              </Badge>
            )}
          </span>
          <span>
            <span className="sr-only">{t("columns.source")}: </span>
            <Badge variant="outline" className={cn("font-medium", TONE_CLASSES[SOURCE_TONE[source]])}>
              {t(`sources.${source}`)}
            </Badge>
          </span>
          {/* Below the wide layout the entry is two lines: this empty element is the line break (and takes no cell in the grid). */}
          <span className="basis-full xl:hidden" aria-hidden />
          <span className="min-w-0 font-mono text-xs break-all">
            <span className="sr-only">{t("columns.action")}: </span>
            {row.action}
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5 text-xs">
            <span className="sr-only">{t("columns.entity")}: </span>
            <span className="shrink-0 font-medium">{row.entityType}</span>
            {row.entityId && (
              <span className="min-w-0 truncate font-mono text-muted-foreground" title={row.entityId}>
                {row.entityId}
              </span>
            )}
          </span>
          <span className="font-mono text-xs">
            <span className="sr-only">{t("columns.warehouse")}: </span>
            {row.warehouseCode ?? "—"}
          </span>
          <span className="font-mono text-xs text-muted-foreground">
            <span className="sr-only">{t("columns.request")}: </span>
            {row.requestId ? row.requestId.slice(0, 8) : "—"}
          </span>
          <span className="sr-only">{t("details.toggle")}</span>
        </summary>

        <div className="space-y-4 border-t bg-muted/20 px-4 py-4">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            <Fact label={t("details.occurredAt")}>{row.occurredAt.toISOString()}</Fact>
            <Fact label={t("details.entityId")}>{row.entityId ?? "—"}</Fact>
            <Fact label={t("details.requestId")}>{row.requestId ?? "—"}</Fact>
            <Fact label={t("details.ip")}>{row.ipAddress ?? "—"}</Fact>
            {row.apiKeyId && <Fact label={t("details.apiKey")}>{row.apiKeyId}</Fact>}
          </dl>
          {hasValues ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <JsonBlock title={t("details.before")} value={row.before} />
              <JsonBlock title={t("details.after")} value={row.after} />
              <JsonBlock title={t("details.metadata")} value={row.metadata} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("details.noData")}</p>
          )}
          {hasValues && <p className="text-xs text-muted-foreground">{t("details.redacted")}</p>}
        </div>
      </details>
    </li>
  );
}
