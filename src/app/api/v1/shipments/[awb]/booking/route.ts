import { apiRoute } from "@/lib/integration/api/handler";
import { bookingBody } from "@/lib/integration/api/schemas";
import { recordBooking } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** POST /api/v1/shipments/{awb}/booking — the TMS reports its carrier booking. */
export const POST = apiRoute<Parameters<typeof recordBooking>[3], { awb: string }>({ scope: "shipments:write", body: bookingBody }, async ({ actor, principal, params }, body) => ({
  data: await recordBooking(actor, principal, params.awb, body),
}));