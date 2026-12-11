"use client";

import { AlertTriangle, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { initialHubState, type HubFormState } from "./hub-shared";
import { SecretBox } from "./secret-box";
import { StateError } from "./state-error";

interface Props {
  /** Server action. It redirects on success, or returns a secret (rotation) or an error. */
  action: (state: HubFormState, formData: FormData) => Promise<HubFormState>;
  /** Hidden fields sent with the confirmation (the record id). */
  hidden: Record<string, string>;
  label: string;
  icon?: ReactNode;
  confirmTitle: string;
  confirmBody: string;
  confirmLabel: string;
  /** Final or disruptive actions are drawn in the destructive colour. */
  destructive?: boolean;
  /** Set when the action returns a secret: it is shown in its place, once. */
  secretTitle?: string;
  secretDescription?: string;
  /** Links under the secret box. */
  afterSecret?: ReactNode;
}

/**
 * A button that never acts on its own: it opens an explicit confirmation (focus moves to "Cancel", Escape closes it),
 * and only the confirm button submits. The form holds no text field, so Enter can never submit it implicitly.
 */
export function ConfirmAction({
  action, hidden, label, icon, confirmTitle, confirmBody, confirmLabel, destructive, secretTitle, secretDescription, afterSecret,
}: Props) {
  const tCommon = useTranslations("common");
  const [state, formAction, pending] = useActionState(action, initialHubState);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const base = useId();
  const panelId = `${base}-panel`;
  const titleId = `${base}-title`;
  const bodyId = `${base}-body`;

  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !pending) {
      event.stopPropagation();
      close();
    }
  };

  if (state.secret && secretTitle && secretDescription) {
    return (
      <SecretBox title={secretTitle} secret={state.secret} description={secretDescription}>
        {afterSecret}
      </SecretBox>
    );
  }

  return (
    <div className="space-y-3">
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        className={destructive ? "text-destructive hover:text-destructive" : undefined}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(true)}
      >
        {icon}
        {label}
      </Button>

      {open && (
        <form
          id={panelId}
          action={formAction}
          role="alertdialog"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          onKeyDown={onKeyDown}
          className="space-y-3 rounded-xl border-2 border-warning bg-warning/10 p-4"
        >
          {Object.entries(hidden).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <p id={titleId} className="flex items-center gap-2 text-base font-semibold text-warning">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            {confirmTitle}
          </p>
          <p id={bodyId} className="text-sm">
            {confirmBody}
          </p>
          <StateError state={state} />
          <div className="flex flex-wrap gap-2">
            <Button ref={cancelRef} type="button" variant="outline" onClick={close} disabled={pending}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={pending}>
              {pending && <Loader2 className="animate-spin" aria-hidden />}
              {confirmLabel}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
