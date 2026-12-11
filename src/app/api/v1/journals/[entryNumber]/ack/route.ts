import { apiRoute } from "@/lib/integration/api/handler";
import { journalAckBody } from "@/lib/integration/api/schemas";
import { acknowledgeJournal } from "@/lib/integration/api/services";

export const dynamic = "force-dynamic";

/** POST /api/v1/journals/{entryNumber}/ack — the accounting system confirms (or rejects) a journal. */
export const POST = apiRoute<Parameters<typeof acknowledgeJournal>[3], { entryNumber: string }>({ scope: "journals:write", body: journalAckBody }, async ({ actor, principal, params }, body) => ({
  data: await acknowledgeJournal(actor, principal, params.entryNumber, body),
}));