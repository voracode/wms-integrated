"use client";

import { useTranslations } from "next-intl";
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Row selection + bulk actions for a server-rendered table.
 *
 * The table lives inside a real <form>; ticked rows submit as repeated `ids`
 * fields to the server action on the button that was pressed, so it keeps
 * working without client-side state beyond the "N selected" counter.
 */

interface BulkContext {
  count: number;
  selectAll: (checked: boolean) => void;
}
const Ctx = createContext<BulkContext | null>(null);

export function BulkForm({ children, className }: { children: ReactNode; className?: string }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [count, setCount] = useState(0);

  const recount = useCallback(() => {
    setCount(formRef.current?.querySelectorAll<HTMLInputElement>('input[name="ids"]:checked').length ?? 0);
  }, []);

  const selectAll = useCallback(
    (checked: boolean) => {
      formRef.current?.querySelectorAll<HTMLInputElement>('input[name="ids"]').forEach((box) => (box.checked = checked));
      recount();
    },
    [recount],
  );

  return (
    <Ctx.Provider value={{ count, selectAll }}>
      <form ref={formRef} onChange={recount} className={className}>
        {children}
      </form>
    </Ctx.Provider>
  );
}

const boxClass = "size-[18px] cursor-pointer rounded border-input accent-[var(--primary)]";

export function BulkSelectAll() {
  const t = useTranslations("list");
  const ctx = useContext(Ctx);
  return (
    <input
      type="checkbox"
      aria-label={t("selectAll")}
      className={boxClass}
      onChange={(event) => ctx?.selectAll(event.target.checked)}
    />
  );
}

export function BulkRow({ id, label }: { id: string; label: string }) {
  return <input type="checkbox" name="ids" value={id} aria-label={label} className={boxClass} />;
}

export interface BulkActionDef {
  label: string;
  /** Server action receiving the FormData with the selected `ids`. */
  action: (formData: FormData) => void | Promise<void>;
  destructive?: boolean;
}

/** Appears once at least one row is ticked. */
export function BulkBar({ actions }: { actions: BulkActionDef[] }) {
  const t = useTranslations("table");
  const ctx = useContext(Ctx);
  const count = ctx?.count ?? 0;

  return (
    <div
      role="region"
      aria-live="polite"
      className={cn(
        "flex flex-wrap items-center gap-2 border-b bg-accent/60 px-4 py-2.5 transition-[opacity] ",
        count === 0 && "hidden",
      )}
    >
      <span className="text-sm font-medium tabular">{t("selected", { count })}</span>
      <div className="ml-auto flex flex-wrap gap-2">
        {actions.map((action) => (
          <Button
            key={action.label}
            type="submit"
            size="sm"
            variant={action.destructive ? "destructive" : "outline"}
            formAction={action.action}
            disabled={count === 0}
          >
            {action.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
