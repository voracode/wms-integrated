import { z } from "zod";

import { DomainError } from "@/lib/domain";
import { listJournals } from "@/lib/integration/api/feeds";
import { apiRoute, pageQuery } from "@/lib/integration/api/handler";

export const dynamic = "force-dynamic";

const query = pageQuery.extend({ status: z.enum(["PENDING", "POSTED", "FAILED"]).optional() });

/** GET /api/v1/journals — stream in creation order; pass the returned nextCursor to continue. */
export const GET = apiRoute({ scope: "journals:read" }, async ({ query: search, principal }) => {
  const parsed = query.safeParse(Object.fromEntries(search));
  if (!parsed.success) throw new DomainError("invalidQuantity");
  return { data: await listJournals(principal.businessUnitId, { limit: parsed.data.limit, cursor: parsed.data.cursor }, parsed.data.status) };
});