import { apiRoute } from "@/lib/integration/api/handler";
import { orderBody } from "@/lib/integration/api/schemas";
import { createOrderFromApi } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** POST /api/v1/orders — a marketplace / web-shop order; stock is reserved straight away (FEFO/FIFO). */
export const POST = apiRoute({ scope: "orders:write", body: orderBody }, async ({ actor, principal }, body) => ({
  status: 201,
  data: await createOrderFromApi(actor, principal, body),
}));