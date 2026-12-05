import { z } from "zod";

import { DomainError } from "@/lib/domain";
import { apiRoute } from "@/lib/integration/api/handler";
import { getOrderForApi } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** GET /api/v1/orders/{externalOrderId}?channel=CODE — status, lines and shipments of an order. */
export const GET = apiRoute<undefined, { externalOrderId: string }>({ scope: "orders:read" }, async ({ params, query, principal }) => {
  const channel = z.string().min(1).max(64).safeParse(query.get("channel"));
  if (!channel.success) throw new DomainError("channelRequired");
  return { data: await getOrderForApi(principal, channel.data, params.externalOrderId) };
});