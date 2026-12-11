import { DomainError } from "@/lib/domain";
import { listReceipts } from "@/lib/integration/api/feeds";
import { apiRoute, pageQuery } from "@/lib/integration/api/handler";

export const dynamic = "force-dynamic";

/** GET /api/v1/receipts — completed and in-progress goods receipts. Pass the returned nextCursor to continue. */
export const GET = apiRoute({ scope: "receipts:read" }, async ({ query: search, principal }) => {
  const parsed = pageQuery.safeParse(Object.fromEntries(search));
  if (!parsed.success) throw new DomainError("invalidQuantity");
  return { data: await listReceipts(principal.businessUnitId, parsed.data) };
});