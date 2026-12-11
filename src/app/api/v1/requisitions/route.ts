import { z } from "zod";

import { DomainError } from "@/lib/domain";
import { listRequisitions } from "@/lib/integration/api/feeds";
import { apiRoute, pageQuery } from "@/lib/integration/api/handler";

export const dynamic = "force-dynamic";

const query = pageQuery.extend({ status: z.enum(["DRAFT", "PENDING_APPROVAL", "APPROVED", "SENT_TO_ERP", "REJECTED", "CANCELLED"]).optional() });

/** GET /api/v1/requisitions — stream in creation order; pass the returned nextCursor to continue. */
export const GET = apiRoute({ scope: "requisitions:read" }, async ({ query: search, principal }) => {
  const parsed = query.safeParse(Object.fromEntries(search));
  if (!parsed.success) throw new DomainError("invalidQuantity");
  return { data: await listRequisitions(principal.businessUnitId, { limit: parsed.data.limit, cursor: parsed.data.cursor }, parsed.data.status) };
});