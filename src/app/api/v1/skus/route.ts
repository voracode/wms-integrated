import { apiRoute } from "@/lib/integration/api/handler";
import { skuBody } from "@/lib/integration/api/schemas";
import { upsertSku } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** POST /api/v1/skus — create or update a SKU by code (ERP master data). */
export const POST = apiRoute({ scope: "skus:write", body: skuBody }, async ({ actor, principal }, body) => {
  const result = await upsertSku(actor, principal, body);
  return { status: result.created ? 201 : 200, data: result };
});