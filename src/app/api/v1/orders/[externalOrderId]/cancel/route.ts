import { apiRoute } from "@/lib/integration/api/handler";
import { cancelBody } from "@/lib/integration/api/schemas";
import { cancelOrderFromApi } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** POST /api/v1/orders/{externalOrderId}/cancel — only until something has been picked. */
export const POST = apiRoute<{ channel: string; reason: string }, { externalOrderId: string }>({ scope: "orders:write", body: cancelBody }, async ({ actor, principal, params }, body) => ({
  data: await cancelOrderFromApi(actor, principal, body.channel, params.externalOrderId, body.reason),
}));