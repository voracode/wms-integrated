"use client";

import { Barcode, ClipboardList, Loader2, Search, ShoppingCart, Truck, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { StatusBadge } from "@/components/ui/status-badge";
import { searchAction, type SearchHit, type SearchHitType } from "@/lib/actions/search";
import { cn } from "@/lib/utils";

const MIN_CHARS = 2;
const DEBOUNCE_MS = 250;

const GROUP_ORDER: SearchHitType[] = ["sku", "purchaseOrder", "salesOrder", "shipment"];
const ICONS: Record<SearchHitType, LucideIcon> = {
  sku: Barcode,
  purchaseOrder: ClipboardList,
  salesOrder: ShoppingCart,
  shipment: Truck,
};

/**
 * Global search over SKU / PO / order / AWB.
 * Keyboard-first: "/" focuses it, ↑ ↓ move, Enter opens, Esc closes. Barcode
 * scanners type the code and press Enter, so Enter on a single match opens it.
 */
export function GlobalSearch({ autoFocus = false, onNavigate }: { autoFocus?: boolean; onNavigate?: () => void }) {
  const t = useTranslations("search");
  const tTop = useTranslations("topbar");
  const router = useRouter();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [active, setActive] = useState(-1);

  // Hits shown grouped, but navigated linearly — keep one flat, ordered list.
  const ordered = GROUP_ORDER.flatMap((type) => hits.filter((h) => h.type === type));

  const run = useCallback(async (text: string): Promise<SearchHit[]> => {
    const id = ++requestId.current;
    setLoading(true);
    let response;
    try {
      response = await searchAction(text);
    } catch {
      // An expired session or a network drop must not leave the spinner running or an unhandled rejection behind.
      if (id === requestId.current) {
        setHits([]);
        setSearched(true);
        setLoading(false);
      }
      return [];
    }
    if (id !== requestId.current) return []; // a newer keystroke superseded this request
    setHits(response.hits);
    setSearched(true);
    setActive(-1);
    setLoading(false);
    return response.hits;
  }, []);

  /** Drop results and cancel any in-flight request (called from event handlers, not effects). */
  const clearResults = useCallback(() => {
    requestId.current++;
    setHits([]);
    setSearched(false);
    setLoading(false);
    setActive(-1);
  }, []);

  // Debounced search-as-you-type. Short queries are cleared by the input handler.
  useEffect(() => {
    const text = query.trim();
    if (text.length < MIN_CHARS) return;
    const timer = setTimeout(() => void run(text), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, run]);

  // "/" focuses the search from anywhere outside a text field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const go = (hit: SearchHit) => {
    setOpen(false);
    setQuery("");
    clearResults();
    onNavigate?.();
    router.push(hit.href);
  };

  const onKeyDown = async (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (ordered.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((index) => (index + step + ordered.length) % ordered.length);
    } else if (event.key === "Escape") {
      if (open) setOpen(false);
      else {
        setQuery("");
        clearResults();
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const picked = ordered[active];
      if (picked) return go(picked);

      const text = query.trim();
      if (text.length < MIN_CHARS) return;
      // Scanner flow: don't wait for the debounce, and open a lone match straight away.
      const found = ordered.length > 0 && searched ? ordered : await run(text);
      if (found.length === 1 && found[0]) go(found[0]);
      else setOpen(true);
    }
  };

  const showPanel = open && query.trim().length > 0;
  let index = -1;

  return (
    <div className="relative w-full">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        aria-label={t("label")}
        placeholder={tTop("searchPlaceholder")}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        autoFocus={autoFocus}
        value={query}
        onChange={(event) => {
          const next = event.target.value;
          setQuery(next);
          setOpen(true);
          if (next.trim().length < MIN_CHARS) clearResults();
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown}
        className={cn(
          "h-10 w-full rounded-lg border border-input bg-background pr-16 pl-9 text-base shadow-xs md:text-sm",
          "placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none",
        )}
      />
      <div className="absolute top-1/2 right-2.5 flex -translate-y-1/2 items-center gap-1.5">
        {loading ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label={t("searching")} />
        ) : (
          <kbd
            className="hidden rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground md:inline"
            title={tTop("searchShortcut")}
          >
            /
          </kbd>
        )}
      </div>

      {showPanel && (
        <div
          id={listId}
          role="listbox"
          aria-label={t("label")}
          className="absolute top-full right-0 left-0 z-50 mt-1.5 max-h-[70vh] overflow-y-auto rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg"
        >
          {query.trim().length < MIN_CHARS ? (
            <p className="px-3 py-4 text-sm text-muted-foreground">{t("minChars")}</p>
          ) : loading && !searched ? (
            <p className="px-3 py-4 text-sm text-muted-foreground">{t("searching")}</p>
          ) : searched && ordered.length === 0 ? (
            <p className="px-3 py-4 text-sm text-muted-foreground">{t("noResults", { query: query.trim() })}</p>
          ) : (
            GROUP_ORDER.map((type) => {
              const group = hits.filter((h) => h.type === type);
              if (group.length === 0) return null;
              const Icon = ICONS[type];
              return (
                <div key={type} role="group" aria-label={t(`groups.${type}`)} className="py-1">
                  <div className="px-3 py-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                    {t(`groups.${type}`)}
                  </div>
                  {group.map((hit) => {
                    index += 1;
                    const position = index;
                    return (
                      <div
                        key={hit.id}
                        id={`${listId}-${position}`}
                        role="option"
                        aria-selected={position === active}
                        // mouseDown (not click) so it fires before the input's blur closes the panel.
                        onMouseDown={(event) => {
                          event.preventDefault();
                          go(hit);
                        }}
                        onMouseEnter={() => setActive(position)}
                        className={cn(
                          "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2",
                          position === active && "bg-accent text-accent-foreground",
                        )}
                      >
                        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium tabular">{hit.title}</div>
                          <div className="truncate text-xs text-muted-foreground">{hit.subtitle}</div>
                        </div>
                        {hit.status && <StatusBadge status={hit.status} className="hidden sm:inline-flex" />}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
