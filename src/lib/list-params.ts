/**
 * URL-driven list state (search, filters, sort, pagination). The URL is the
 * single source of truth, so every list view is linkable, refreshable and works
 * with the browser's back button; the server reads it to build the query.
 */

export type SortDirection = "asc" | "desc";

export interface ListParams {
  q: string;
  page: number;
  pageSize: number;
  sort: string;
  dir: SortDirection;
  filters: Record<string, string>;
}

export interface ListConfig {
  /** Columns the user may sort by; anything else falls back to the default. */
  sortKeys: readonly string[];
  defaultSort: string;
  defaultDir?: SortDirection;
  /** Query-string filters this list understands (values are free text here; validate when querying). */
  filterKeys?: readonly string[];
  pageSizes?: readonly number[];
  defaultPageSize?: number;
}

export type RawSearchParams = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined): string => (Array.isArray(value) ? (value[0] ?? "") : (value ?? ""));

const positiveInt = (value: string, fallback: number): number => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function parseListParams(raw: RawSearchParams, config: ListConfig): ListParams {
  const pageSizes = config.pageSizes ?? [10, 25, 50, 100];
  const defaultPageSize = config.defaultPageSize ?? 25;
  const sizeCandidate = positiveInt(first(raw.pageSize), defaultPageSize);

  const sortCandidate = first(raw.sort);
  const dirCandidate = first(raw.dir);

  return {
    q: first(raw.q).trim().slice(0, 100),
    page: Math.min(positiveInt(first(raw.page), 1), 100_000),
    pageSize: pageSizes.includes(sizeCandidate) ? sizeCandidate : defaultPageSize,
    sort: config.sortKeys.includes(sortCandidate) ? sortCandidate : config.defaultSort,
    dir: dirCandidate === "asc" || dirCandidate === "desc" ? dirCandidate : (config.defaultDir ?? "asc"),
    filters: Object.fromEntries((config.filterKeys ?? []).map((key) => [key, first(raw[key]).trim()]).filter(([, v]) => v)),
  };
}

/** Prisma skip/take for the current page. */
export const pageWindow = (params: Pick<ListParams, "page" | "pageSize">) => ({
  skip: (params.page - 1) * params.pageSize,
  take: params.pageSize,
});

export const pageCount = (total: number, pageSize: number): number => Math.max(1, Math.ceil(total / pageSize));

/** Clamp an out-of-range page (e.g. after deleting rows) to the last real page. */
export const clampPage = (page: number, total: number, pageSize: number): number =>
  Math.min(page, pageCount(total, pageSize));

/**
 * Build "?q=…&sort=…" for a link, applying overrides and omitting defaults so
 * URLs stay short. Setting an override to null/"" removes it.
 */
export function listHref(
  basePath: string,
  params: ListParams,
  config: ListConfig,
  overrides: Partial<Record<"q" | "page" | "pageSize" | "sort" | "dir", string | number | null>> & { filters?: Record<string, string | null> } = {},
): string {
  const search = new URLSearchParams();
  const set = (key: string, value: string | number | null | undefined) => {
    if (value !== null && value !== undefined && String(value) !== "") search.set(key, String(value));
  };
  const pick = <K extends "q" | "page" | "pageSize" | "sort" | "dir">(key: K, current: string | number) =>
    key in overrides ? overrides[key] : current;

  const sort = pick("sort", params.sort);
  const dir = pick("dir", params.dir);
  const pageSize = pick("pageSize", params.pageSize);
  const page = pick("page", params.page);

  set("q", pick("q", params.q));
  for (const key of config.filterKeys ?? []) {
    const value = overrides.filters && key in overrides.filters ? overrides.filters[key] : params.filters[key];
    set(key, value);
  }
  if (sort !== config.defaultSort || dir !== (config.defaultDir ?? "asc")) {
    set("sort", sort);
    set("dir", dir);
  }
  if (Number(pageSize) !== (config.defaultPageSize ?? 25)) set("pageSize", pageSize);
  if (Number(page) > 1) set("page", page);

  const query = search.toString();
  return query ? `${basePath}?${query}` : basePath;
}

/** Page numbers to render: 1 … (p-1) p (p+1) … N, with "gap" markers. */
export function pageButtons(page: number, pages: number): (number | "gap")[] {
  const wanted = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const sorted = [...wanted].sort((a, b) => a - b);
  const out: (number | "gap")[] = [];
  sorted.forEach((n, i) => {
    const previous = sorted[i - 1];
    if (previous !== undefined && n - previous > 1) out.push("gap");
    out.push(n);
  });
  return out;
}
