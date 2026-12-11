"use client";

import { Eye, EyeOff, Lock, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";

import { useFormState } from "@/components/forms/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface Row {
  id: number;
  name: string;
  value: string;
}

interface Props {
  /** True on the edit screen: stored headers can be kept or replaced. */
  editing: boolean;
  /** NAMES of the stored headers. Their values are never sent to the browser. */
  storedNames: readonly string[];
  maxRows: number;
}

/**
 * Custom headers of an endpoint (typically a partner's API key), as name/value rows. The values are credentials:
 * they are typed into password fields and, once saved, never shown again. When editing, the stored names are listed as
 * "stored (hidden)" and the administrator either keeps them or replaces the whole set (no rows = remove them all).
 */
export function HeaderRows({ editing, storedNames, maxRows }: Props) {
  const t = useTranslations("hubAdmin.headers");
  const { state } = useFormState();
  const base = useId();
  const nextId = useRef(0);
  const [mode, setMode] = useState<"keep" | "replace">(editing ? "keep" : "replace");
  const [rows, setRows] = useState<Row[]>([]);
  const [reveal, setReveal] = useState(false);

  const tv = useTranslations("validation");
  const fieldCode = state.fieldErrors?.headers;
  const error = fieldCode ? (tv.has(fieldCode as never) ? tv(fieldCode as never) : tv("invalidValue")) : null;

  const addRow = () => {
    const id = nextId.current;
    nextId.current += 1;
    setRows((current) => [...current, { id, name: "", value: "" }]);
  };
  const removeRow = (id: number) => setRows((current) => current.filter((row) => row.id !== id));
  const change = (id: number, field: "name" | "value", text: string) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, [field]: text } : row)));

  return (
    <fieldset className="min-w-0 space-y-4 border-0 p-0 sm:col-span-2">
      <legend className="text-sm font-medium">{t("legend")}</legend>
      <p className="text-xs text-muted-foreground">{t("description")}</p>

      {editing && (
        <div className="space-y-3 rounded-lg border p-3">
          <div className="flex items-start gap-3">
            <input
              id={`${base}-keep`}
              type="radio"
              name="headersMode"
              value="keep"
              checked={mode === "keep"}
              onChange={() => setMode("keep")}
              className="mt-0.5 size-[18px] cursor-pointer accent-[var(--primary)]"
            />
            <div className="space-y-1">
              <label htmlFor={`${base}-keep`} className="cursor-pointer text-sm font-medium">
                {t("keep")}
              </label>
              {storedNames.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("noneStored")}</p>
              ) : (
                <ul className="flex flex-wrap gap-1.5" aria-label={t("storedList")}>
                  {storedNames.map((name) => (
                    <li key={name} className="inline-flex items-center gap-1.5 rounded-md border bg-muted px-2 py-0.5 text-xs">
                      <Lock className="size-3 text-muted-foreground" aria-hidden />
                      <span className="font-mono">{name}</span>
                      <span className="text-muted-foreground">{t("storedHidden")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="flex items-start gap-3">
            <input
              id={`${base}-replace`}
              type="radio"
              name="headersMode"
              value="replace"
              checked={mode === "replace"}
              onChange={() => setMode("replace")}
              className="mt-0.5 size-[18px] cursor-pointer accent-[var(--primary)]"
            />
            <div className="space-y-0.5">
              <label htmlFor={`${base}-replace`} className="cursor-pointer text-sm font-medium">
                {t("replace")}
              </label>
              <p className="text-xs text-muted-foreground">{t("replaceHint")}</p>
            </div>
          </div>
        </div>
      )}

      {mode === "replace" && (
        <div className="space-y-3">
          {rows.length > 0 && (
            <ul className="space-y-2">
              {rows.map((row, index) => (
                <li key={row.id} className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] sm:items-center">
                  <Input
                    name={`headerName_${row.id}`}
                    value={row.name}
                    onChange={(event) => change(row.id, "name", event.target.value)}
                    aria-label={t("nameRow", { n: index + 1 })}
                    placeholder={t("namePlaceholder")}
                    maxLength={64}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    className="font-mono"
                  />
                  <Input
                    name={`headerValue_${row.id}`}
                    type={reveal ? "text" : "password"}
                    value={row.value}
                    onChange={(event) => change(row.id, "value", event.target.value)}
                    aria-label={t("valueRow", { n: index + 1 })}
                    placeholder={t("valuePlaceholder")}
                    maxLength={1024}
                    autoComplete="new-password"
                    spellCheck={false}
                    className="font-mono"
                  />
                  <Button type="button" variant="ghost" size="icon" className="text-destructive hover:text-destructive" onClick={() => removeRow(row.id)} aria-label={t("removeRow", { n: index + 1 })}>
                    <Trash2 aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {rows.length === 0 && editing && <p className="text-xs text-muted-foreground">{t("willRemoveAll")}</p>}

          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" size="sm" onClick={addRow} disabled={rows.length >= maxRows}>
              <Plus aria-hidden />
              {t("add")}
            </Button>
            <span className="text-xs text-muted-foreground">{t("count", { count: rows.length, max: maxRows })}</span>
            {rows.length > 0 && (
              <Button type="button" variant="ghost" size="sm" aria-pressed={reveal} onClick={() => setReveal((current) => !current)}>
                {reveal ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                {reveal ? t("hideValues") : t("showValues")}
              </Button>
            )}
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
