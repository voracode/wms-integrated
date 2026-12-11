/**
 * Route-optimised picking: a picker walks the warehouse once, so tasks are ordered by the walking sequence of their
 * bins (`Bin.pickSequence`, laid out as a serpentine through the aisles). Bins without a sequence (0 = not on the
 * walking route) go last, and ties are broken by bin code and id so the same tasks always give the same route.
 */

export interface RouteStop {
  id: string;
  binCode: string;
  pickSequence: number;
}

const rank = (stop: RouteStop): number => (stop.pickSequence > 0 ? stop.pickSequence : Number.POSITIVE_INFINITY);

export function compareStops(a: RouteStop, b: RouteStop): number {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (a.binCode !== b.binCode) return a.binCode < b.binCode ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The stops in walking order. */
export function routeOrder<T extends RouteStop>(stops: readonly T[]): T[] {
  return [...stops].sort(compareStops);
}

/** 1-based position of every stop on the route. */
export function assignRoute(stops: readonly RouteStop[]): Map<string, number> {
  return new Map(routeOrder(stops).map((stop, index) => [stop.id, index + 1]));
}

/** Consecutive stops at the same bin, so a picker serving several orders at one shelf takes everything in one visit. */
export function groupByBin<T extends RouteStop>(ordered: readonly T[]): { binCode: string; stops: T[] }[] {
  const groups: { binCode: string; stops: T[] }[] = [];
  for (const stop of ordered) {
    const last = groups.at(-1);
    if (last && last.binCode === stop.binCode) last.stops.push(stop);
    else groups.push({ binCode: stop.binCode, stops: [stop] });
  }
  return groups;
}

/** How many bin visits a route needs (a measure of walking, shown on the wave screen). */
export function binVisits(ordered: readonly RouteStop[]): number {
  return groupByBin(ordered).length;
}
