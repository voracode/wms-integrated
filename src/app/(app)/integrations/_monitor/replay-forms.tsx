import { RotateCw } from "lucide-react";

import { Button } from "@/components/ui/button";

import { replayAllAction, replayDeliveryAction } from "./actions";

/** The dead-letter filter, carried through the form so the redirect lands on the same filtered list. */
export interface CarriedFilter {
  endpoint?: string;
  event?: string;
  q?: string;
}

function CarriedFields({ filter }: { filter: CarriedFilter }) {
  return (
    <>
      {filter.endpoint && <input type="hidden" name="endpoint" value={filter.endpoint} />}
      {filter.event && <input type="hidden" name="event" value={filter.event} />}
      {filter.q && <input type="hidden" name="q" value={filter.q} />}
    </>
  );
}

/** Replay one dead delivery. A plain form: it works without JavaScript and the server re-checks everything. */
export function ReplayButton({
  id,
  from,
  filter = {},
  label,
  ariaLabel,
  size = "sm",
  variant = "outline",
}: {
  id: string;
  from: "detail" | "list";
  filter?: CarriedFilter;
  label: string;
  ariaLabel?: string;
  size?: "sm" | "default";
  variant?: "outline" | "default";
}) {
  return (
    <form action={replayDeliveryAction}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="from" value={from} />
      <CarriedFields filter={filter} />
      <Button type="submit" size={size} variant={variant} aria-label={ariaLabel}>
        <RotateCw aria-hidden />
        {label}
      </Button>
    </form>
  );
}

/** Replay everything the current dead-letter filter matches (the action applies the cap). */
export function ReplayAllButton({ filter, label, describedBy }: { filter: CarriedFilter; label: string; describedBy: string }) {
  return (
    <form action={replayAllAction}>
      <CarriedFields filter={filter} />
      {/* It sits in the dark page banner, so it is the light secondary button. */}
      <Button type="submit" variant="secondary" aria-describedby={describedBy}>
        <RotateCw aria-hidden />
        {label}
      </Button>
    </form>
  );
}
