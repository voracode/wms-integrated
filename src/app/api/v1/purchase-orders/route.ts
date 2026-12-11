import { apiRoute } from "@/lib/integration/api/handler";
import { purchaseOrderBody } from "@/lib/integration/api/schemas";
import { createPurchaseOrderFromApi } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** POST /api/v1/purchase-orders — an ERP purchase order, one per external id. */
export const POST = apiRoute({ scope: "purchase-orders:write", body: purchaseOrderBody }, async ({ actor, principal }, body) => ({
  status: 201,
  data: await createPurchaseOrderFromApi(actor, principal, body),
}));