import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { listHref, pageButtons, pageCount, type ListConfig, type ListParams } from "@/lib/list-params";
import { cn } from "@/lib/utils";

const linkClass =
  "inline-flex min-h-9 min-w-9 items-center justify-center rounded-md border px-2.5 text-sm font-medium tabular transition-colors hover:bg-muted";

/** "Showing 26–50 of 130" + previous / numbered / next links. Renders nothing for an empty list. */
export async function Pagination({
  total,
  basePath,
  params,
  config,
}: {
  total: number;
  basePath: string;
  params: ListParams;
  config: ListConfig;
}) {
  if (total === 0) return null;
  const t = await getTranslations("table");
  const pages = pageCount(total, params.pageSize);
  const page = Math.min(params.page, pages);
  const from = (page - 1) * params.pageSize + 1;
  const to = Math.min(page * params.pageSize, total);
  const href = (p: number) => listHref(basePath, params, config, { page: p });

  return (
    <nav aria-label={t("pagination")} className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
      <p className="text-sm text-muted-foreground tabular">{t("showing", { from, to, total })}</p>
      {pages > 1 && (
        <ul className="flex items-center gap-1">
          <li>
            {page > 1 ? (
              <Link href={href(page - 1)} className={linkClass} aria-label={t("previousPage")}>
                <ChevronLeft className="size-4" aria-hidden />
              </Link>
            ) : (
              <span className={cn(linkClass, "pointer-events-none opacity-40")} aria-hidden>
                <ChevronLeft className="size-4" />
              </span>
            )}
          </li>
          {pageButtons(page, pages).map((entry, index) =>
            entry === "gap" ? (
              <li key={`gap-${index}`} className="px-1 text-muted-foreground" aria-hidden>
                …
              </li>
            ) : (
              <li key={entry}>
                <Link
                  href={href(entry)}
                  aria-current={entry === page ? "page" : undefined}
                  className={cn(linkClass, entry === page && "border-primary bg-primary text-primary-foreground hover:bg-primary")}
                >
                  {entry}
                </Link>
              </li>
            ),
          )}
          <li>
            {page < pages ? (
              <Link href={href(page + 1)} className={linkClass} aria-label={t("nextPage")}>
                <ChevronRight className="size-4" aria-hidden />
              </Link>
            ) : (
              <span className={cn(linkClass, "pointer-events-none opacity-40")} aria-hidden>
                <ChevronRight className="size-4" />
              </span>
            )}
          </li>
        </ul>
      )}
    </nav>
  );
}
