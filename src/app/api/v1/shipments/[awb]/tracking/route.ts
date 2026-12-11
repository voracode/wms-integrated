import { apiRoute } from "@/lib/integration/api/handler";
import { trackingBody } from "@/lib/integration/api/schemas";
import { recordTracking } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** POST /api/v1/shipments/{awb}/tracking — carrier events (idempotent per externalEventId). */
export const POST = apiRoute<Parameters<typeof recordTracking>[3], { awb: string }>({ scope: "tracking:write", body: trackingBody }, async ({ actor, principal, params }, body) => ({
  data: await recordTracking(actor, principal, params.awb, body),
}));