/**
 * The business unit code of a row, shown beside its code in a list. Lists show it in group mode only: with one unit
 * selected every row belongs to that unit, and the tag would repeat the switcher on every line.
 */
export function UnitTag({ code, show }: { code: string; show: boolean }) {
  if (!show) return null;
  return <span className="ml-1.5 rounded border px-1 py-px align-middle font-mono text-[10px] font-medium text-muted-foreground">{code}</span>;
}
