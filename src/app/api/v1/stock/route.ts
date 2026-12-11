import { z } from "zod";

import { DomainError } from "@/lib/domain";
import { apiRoute } from "@/lib/integration/api/handler";
import { availableToPromise } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

const query = z.object({
  channel: z.string().min(1).max(64).optional(),
  warehouse: z.string().min(1).max(64).optional(),
  sku: z.string().max(4000).optional(),
  cursor: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/** GET /api/v1/stock?channel=CODE&sku=A,B&cursor=…&limit=… — available-to-promise per SKU. */
export const GET = apiRoute({ scope: "stock:read" }, async ({ query: search, principal }) => {
  const parsed = query.safeParse(Object.fromEntries(search));
  if (!parsed.success) throw new DomainError("invalidQuantity");
  const skuCodes = parsed.data.sku?.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200);
  const result = await availableToPromise({ principal, channelCode: parsed.data.channel, warehouseCode: parsed.data.warehouse, skuCodes, cursor: parsed.data.cursor, limit: parsed.data.limit });
  return { data: { items: result.items, nextCursor: result.nextCursor } };
});