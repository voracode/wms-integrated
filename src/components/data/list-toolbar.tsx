"use client";

import { Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";

export interface ToolbarFilter {
  name: string;
  label: string;
  options: { value: string; label: string }[];
}

/**
 * Search box + filter dropdowns for a list. Everything is written to the URL
 * (and page resets to 1), so the server renders the filtered, sorted page.
 */
export function ListToolbar({ placeholder, filters = [] }: { placeholder: string; filters?: ToolbarFilter[] }) {
  const t = useTranslations("list");
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();

  const [query, setQuery] = useState(searchParams.get("q") ?? "");
  const lastPushed = useRef(searchParams.get("q") ?? "");

  const push = (changes: Record<string, string>) => {
    const next = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete("page");
    const queryString = next.toString();
    startTransition(() => router.replace(queryString ? `${pathname}?${queryString}` : pathname));
  };

  // Debounced search-as-you-type.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === lastPushed.current) return;
    const timer = setTimeout(() => {
      lastPushed.current = trimmed;
      push({ q: trimmed });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const active = (searchParams.get("q") ?? "") !== "" || filters.some((f) => searchParams.get(f.name));

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-52 flex-1 sm:max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={placeholder}
          aria-label={t("search")}
          autoComplete="off"
          className="h-10 w-full rounded-md border border-input bg-background pr-3 pl-9 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:h-9 md:text-sm"
        />
      </div>

      {filters.map((filter) => (
        <div key={filter.name} className="w-full sm:w-44">
          <NativeSelect
            aria-label={filter.label}
            value={searchParams.get(filter.name) ?? ""}
            onChange={(event) => push({ [filter.name]: event.target.value })}
            className="h-10 md:h-9"
          >
            <option value="">{filter.label}</option>
            {filter.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      ))}

      {active && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setQuery("");
            lastPushed.current = "";
            startTransition(() => router.replace(pathname));
          }}
        >
          <X aria-hidden />
          {t("clear")}
        </Button>
      )}
    </div>
  );
}
