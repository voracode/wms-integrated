import { apiRoute } from "@/lib/integration/api/handler";
import { getShipmentForApi } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** GET /api/v1/shipments/{awb} — shipment status and tracking history. */
export const GET = apiRoute<undefined, { awb: string }>({ scope: "shipments:read" }, async ({ params, principal }) => ({ data: await getShipmentForApi(principal, params.awb) }));