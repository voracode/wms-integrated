"use client";

import { CheckCircle2, Loader2, Plus, ScanLine } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

import { addUnlistedLineAction, saveCountLineAction } from "./actions";

export interface EntryLine {
  id: string;
  binCode: string;
  skuCode: string;
  skuName: string;
  batchNo: string | null;
  counted: string | null;
  /** The approver sent this line back: the counter must count it again, from scratch. */
  recount: boolean;
  /** Only present for approvers or non-blind counts. */
  system: string | null;
}

/**
 * Counter's screen. Each quantity is saved the moment the field is left, so nothing is lost if the handheld drops
 * out. A blind count never receives the system quantity at all (it is not in the props), so it cannot be read from
 * the page.
 */
export function CountEntry({ countId, lines, locale }: { countId: string; lines: EntryLine[]; locale: string }) {
  const t = useTranslations("inventory.counts");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [filter, setFilter] = useState("");
  // A line sent back for recount starts empty and unchecked, so the counter is not anchored on the earlier number.
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, l.recount ? "" : (l.counted ?? "")])));
  const [saved, setSaved] = useState<Record<string, boolean>>(() => Object.fromEntries(lines.map((l) => [l.id, !l.recount && l.counted !== null])));
  // What the server already holds per line: saving again without a change would only move the moment it was counted.
  const lastSaved = useRef<Record<string, string>>(Object.fromEntries(lines.filter((l) => !l.recount && l.counted !== null).map((l) => [l.id, Number(l.counted).toString()])));
  const [message, setMessage] = useState<string | null>(null);
  const [unlisted, setUnlisted] = useState({ binCode: "", skuCode: "", batchNo: "", qty: "" });
  const firstRef = useRef<HTMLInputElement>(null);

  const errorText = (key: string, params: Record<string, string | number>) =>
    tErrors.has(key as never) ? (tErrors as unknown as (k: string, v?: object) => string)(key, params) : tErrors("generic");

  const done = Object.values(saved).filter(Boolean).length;
  const needle = filter.trim().toLowerCase();
  const visible = needle ? lines.filter((l) => l.binCode.toLowerCase().includes(needle) || l.skuCode.toLowerCase().includes(needle)) : lines;

  const save = (line: EntryLine) => {
    const raw = (values[line.id] ?? "").trim().replace(",", ".");
    if (raw === "") return;
    const qty = Number(raw);
    if (!/^\d{1,10}(\.\d{1,3})?$/.test(raw) || !Number.isFinite(qty)) {
      setMessage(errorText("invalidQuantity", {}));
      setSaved((s) => ({ ...s, [line.id]: false }));
      return;
    }
    setMessage(null);
    if (lastSaved.current[line.id] === qty.toString()) {
      setSaved((s) => ({ ...s, [line.id]: true }));
      return;
    }
    startTransition(async () => {
      const result = await saveCountLineAction({ countId, lineId: line.id, qty });
      if (result.ok) {
        lastSaved.current[line.id] = qty.toString();
        setSaved((s) => ({ ...s, [line.id]: true }));
      } else {
        setSaved((s) => ({ ...s, [line.id]: false }));
        setMessage(errorText(result.error, result.params));
      }
    });
  };

  const addUnlisted = (event: FormEvent) => {
    event.preventDefault();
    const qty = Number(unlisted.qty.trim().replace(",", "."));
    if (!unlisted.binCode.trim() || !unlisted.skuCode.trim() || !Number.isFinite(qty) || qty <= 0) {
      setMessage(errorText("invalidQuantity", {}));
      return;
    }
    startTransition(async () => {
      const result = await addUnlistedLineAction({ countId, binCode: unlisted.binCode, skuCode: unlisted.skuCode, batchNo: unlisted.batchNo, qty });
      if (!result.ok) return setMessage(errorText(result.error, result.params));
      setMessage(null);
      setUnlisted({ binCode: unlisted.binCode, skuCode: "", batchNo: "", qty: "" });
      router.refresh();
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-52 flex-1 sm:max-w-sm">
          <ScanLine className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("entry.filter")} aria-label={t("entry.filter")} autoComplete="off" className="pl-9 font-mono" />
        </div>
        <p className="tabular text-sm text-muted-foreground" aria-live="polite">
          {t("entry.progress", { done, total: lines.length })}
        </p>
        {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />}
      </div>

      <div aria-live="assertive" className="min-h-5">
        {message && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {message}
          </p>
        )}
      </div>

      <ul className="divide-y rounded-xl border bg-card">
        {visible.map((line, index) => (
          <li key={line.id} className={cn("grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_9rem_1.5rem] sm:items-center", line.recount && !saved[line.id] && "bg-warning/10")}>
            <div className="min-w-0 text-sm">
              {line.recount && !saved[line.id] && <p className="text-xs font-semibold text-warning">{t("entry.recountFlag")}</p>}
              <p className="truncate">
                <span className="mr-2 font-mono text-xs font-semibold text-brand-teal">{line.binCode}</span>
                <span className="font-mono font-medium">{line.skuCode}</span> <span className="text-muted-foreground">{line.skuName}</span>
              </p>
              {(line.batchNo || line.system !== null) && (
                <p className="text-xs text-muted-foreground">
                  {line.batchNo && <>{t("entry.batch")}: <span className="font-mono">{line.batchNo}</span></>}
                  {line.batchNo && line.system !== null && " · "}
                  {line.system !== null && <>{t("entry.system")}: {formatQuantity(line.system, locale)}</>}
                </p>
              )}
            </div>
            <Input
              ref={index === 0 ? firstRef : undefined}
              value={values[line.id] ?? ""}
              onChange={(e) => {
                setValues((v) => ({ ...v, [line.id]: e.target.value }));
                setSaved((s) => ({ ...s, [line.id]: false }));
              }}
              onBlur={() => save(line)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              inputMode="decimal"
              aria-label={`${t("entry.counted")} ${line.skuCode} ${line.binCode}`}
              className={cn("h-11 text-right text-base", saved[line.id] && "border-success/50")}
            />
            <CheckCircle2 className={cn("size-5", saved[line.id] ? "text-success" : "text-transparent")} aria-hidden />
          </li>
        ))}
        {visible.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted-foreground">{t("entry.nothing")}</li>}
      </ul>

      <form onSubmit={addUnlisted} className="space-y-3 rounded-xl border border-dashed p-4">
        <h3 className="text-sm font-semibold">{t("entry.unlistedTitle")}</h3>
        <p className="text-xs text-muted-foreground">{t("entry.unlistedHint")}</p>
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_6rem_auto] sm:items-end">
          {(
            [
              ["binCode", t("entry.bin"), "font-mono"],
              ["skuCode", t("entry.sku"), "font-mono"],
              ["batchNo", t("entry.batchOptional"), "font-mono"],
              ["qty", t("entry.counted"), "text-right"],
            ] as const
          ).map(([name, label, className]) => (
            <div key={name} className="space-y-1.5">
              <Label htmlFor={`unlisted-${name}`}>{label}</Label>
              <Input
                id={`unlisted-${name}`}
                value={unlisted[name]}
                onChange={(e) => setUnlisted((u) => ({ ...u, [name]: e.target.value }))}
                autoComplete="off"
                inputMode={name === "qty" ? "decimal" : undefined}
                className={className}
              />
            </div>
          ))}
          <Button type="submit" variant="outline" disabled={busy}>
            <Plus aria-hidden />
            {t("entry.add")}
          </Button>
        </div>
      </form>
    </div>
  );
}
