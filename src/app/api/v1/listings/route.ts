import { apiRoute } from "@/lib/integration/api/handler";
import { listingsBody } from "@/lib/integration/api/schemas";
import { upsertListingsFromApi } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/**
 * PUT /api/v1/listings — map the channel's identifiers (e.g. a storefront's variant ids) to the unit's SKUs. Rows for
 * SKUs already listed update their listing; the whole body is taken or refused. Repeating a request changes nothing.
 */
export const PUT = apiRoute({ scope: "listings:write", body: listingsBody }, async ({ actor, principal }, body) => ({
  data: await upsertListingsFromApi(actor, principal, body),
}));