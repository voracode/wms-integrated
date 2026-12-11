import { DomainError } from "@/lib/domain";
import { listValuation } from "@/lib/integration/api/feeds";
import { apiRoute, pageQuery } from "@/lib/integration/api/handler";

export const dynamic = "force-dynamic";

/** GET /api/v1/valuation — inventory value per SKU and warehouse. Pass the returned nextCursor to continue. */
export const GET = apiRoute({ scope: "valuation:read" }, async ({ query: search, principal }) => {
  const parsed = pageQuery.safeParse(Object.fromEntries(search));
  if (!parsed.success) throw new DomainError("invalidQuantity");
  return { data: await listValuation(principal.businessUnitId, parsed.data) };
});