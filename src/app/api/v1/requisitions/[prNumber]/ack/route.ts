import { apiRoute } from "@/lib/integration/api/handler";
import { requisitionAckBody } from "@/lib/integration/api/schemas";
import { acknowledgeRequisition } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** POST /api/v1/requisitions/{prNumber}/ack — the ERP stores its own reference for an approved requisition. */
export const POST = apiRoute<{ externalRef: string }, { prNumber: string }>({ scope: "requisitions:write", body: requisitionAckBody }, async ({ actor, principal, params }, body) => ({
  data: await acknowledgeRequisition(actor, principal, params.prNumber, body.externalRef),
}));