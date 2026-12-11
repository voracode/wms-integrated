"use client";

import type { KeyboardEvent, ReactNode } from "react";

const FIELDS = "input:not([type=hidden]):not([type=submit]):not([disabled]), select:not([disabled]), textarea:not([disabled])";

/**
 * Enter inside a text box moves on to the next field instead of submitting the form. These forms post stock
 * movements, and a barcode scanner types Enter after every code, so a stray Enter must never book anything:
 * only the submit button does. Text areas keep Enter for new lines.
 */
export function EnterAdvances({ children, className }: { children: ReactNode; className?: string }) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (event.key !== "Enter" || event.nativeEvent.isComposing || !(target instanceof HTMLInputElement) || target.type === "checkbox" || target.type === "radio") return;
    event.preventDefault();
    const form = target.form;
    if (!form) return;
    const fields = Array.from(form.querySelectorAll<HTMLElement>(FIELDS));
    fields[fields.indexOf(target) + 1]?.focus();
  };

  return (
    <div className={className} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
