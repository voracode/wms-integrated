"use client";

import { AlertTriangle, Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

interface Props {
  /** What was issued, e.g. "Your new API key". */
  title: string;
  /** The secret itself. Rendered in this box and nowhere else. */
  secret: string;
  /** Short explanation of how the secret is used. */
  description: string;
  /** Links shown under the box (back to the list, open the record…). */
  children?: ReactNode;
}

/**
 * The one place a secret is ever displayed. It carries a warning that it cannot be shown again, a copy button, and
 * takes focus when it appears so a screen reader announces it. The secret is plain component state's child: nothing
 * here writes it to storage, to the URL or to the console.
 */
export function SecretBox({ title, secret, description, children }: Props) {
  const t = useTranslations("hubAdmin.secret");
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [copy, setCopy] = useState<"idle" | "done" | "failed">("idle");
  const base = useId();
  const titleId = `${base}-title`;
  const warningId = `${base}-warning`;
  const valueId = `${base}-value`;

  useEffect(() => {
    boxRef.current?.focus();
  }, []);

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopy("done");
    } catch {
      // Clipboard access can be refused (insecure context, permissions): select the text so Ctrl+C works.
      inputRef.current?.select();
      setCopy("failed");
    }
  };

  return (
    <section
      ref={boxRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={warningId}
      className="space-y-4 rounded-xl border-2 border-warning bg-warning/10 p-5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <h2 id={titleId} className="text-base font-semibold">
        {title}
      </h2>
      <p id={warningId} className="flex items-start gap-2 text-sm font-medium text-warning">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        {t("warning")}
      </p>
      <p className="text-sm text-muted-foreground">{description}</p>

      <div className="flex flex-wrap items-stretch gap-2">
        <label htmlFor={valueId} className="sr-only">
          {t("valueLabel")}
        </label>
        <input
          id={valueId}
          ref={inputRef}
          readOnly
          value={secret}
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
          className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 font-mono text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <Button type="button" variant="outline" className="h-10" onClick={copySecret}>
          {copy === "done" ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copy === "done" ? t("copied") : t("copy")}
        </Button>
      </div>
      <p role="status" aria-live="polite" className="min-h-5 text-sm">
        {copy === "done" && <span className="text-success">{t("copiedHint")}</span>}
        {copy === "failed" && <span className="text-destructive">{t("copyFailed")}</span>}
      </p>

      {children && <div className="flex flex-wrap items-center gap-2 border-t border-warning/30 pt-4">{children}</div>}
    </section>
  );
}
