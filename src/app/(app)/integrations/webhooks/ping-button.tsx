"use client";

import { Loader2, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useActionState } from "react";

import { Button } from "@/components/ui/button";

import { initialHubState } from "../api-keys/_components/hub-shared";
import { StateError } from "../api-keys/_components/state-error";
import { pingEndpointAction } from "./actions";

/**
 * Sends one test event to the endpoint. The result (a link to the delivery, or the reason it was refused) appears in
 * a live region next to the button, so nothing moves and a screen reader hears it.
 */
export function PingButton({ id, disabled }: { id: string; disabled: boolean }) {
  const t = useTranslations("hubAdmin.webhooks");
  const [state, formAction, pending] = useActionState(pingEndpointAction, initialHubState);

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="outline" disabled={disabled || pending}>
        {pending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
        {t("ping")}
      </Button>
      {disabled && <p className="text-xs text-muted-foreground">{t("pingNeedsActive")}</p>}
      <div aria-live="polite">
        {state.deliveryId && (
          <p className="text-sm text-success">
            {t("pingSent")}{" "}
            <Link href={`/integrations/deliveries/${state.deliveryId}`} className="font-medium underline underline-offset-2">
              {t("pingView")}
            </Link>
          </p>
        )}
      </div>
      <StateError state={state} />
    </form>
  );
}
