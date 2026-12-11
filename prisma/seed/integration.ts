import type { IntegrationSystem } from "../../src/generated/prisma/client";
import { encryptSecret, generateApiKey, generateWebhookSecret } from "../../src/lib/crypto";

import type { Db } from "./context";
import type { MasterRefs } from "./master-data";

interface SystemSpec {
  system: IntegrationSystem;
  label: string;
  scopes: string[];
  webhookUrl: string;
  events: string[];
}

const SYSTEMS: SystemSpec[] = [
  {
    system: "ERP",
    label: "ERP",
    scopes: ["skus:write", "purchase-orders:write", "requisitions:read", "requisitions:write", "receipts:read"],
    webhookUrl: "https://erp.example.test/hooks/wms",
    events: ["grn.created", "grn.completed", "requisition.approved"],
  },
  {
    system: "ACCOUNTING",
    label: "Accounting",
    scopes: ["journals:read", "journals:write", "valuation:read"],
    webhookUrl: "https://accounting.example.test/hooks/wms",
    events: ["journal.created"],
  },
  {
    system: "MARKETPLACE",
    label: "Marketplace",
    scopes: ["orders:read", "orders:write", "stock:read", "shipments:read"],
    webhookUrl: "https://marketplace.example.test/hooks/wms",
    events: ["stock.atp_changed", "order.shipped", "order.cancelled"],
  },
  {
    system: "TMS",
    label: "TMS",
    scopes: ["shipments:read", "shipments:write", "tracking:write"],
    webhookUrl: "https://tms.example.test/hooks/wms",
    events: ["shipment.created"],
  },
];

export interface CreatedApiKey {
  name: string;
  key: string;
}

/**
 * One API key (inbound auth) and one webhook endpoint (outbound events) per
 * external system. Endpoints start INACTIVE so nothing is sent to placeholder
 * URLs; configure the real URL and activate in the Integration Hub (Phase 6).
 */
export async function seedIntegration(db: Db, refs: MasterRefs): Promise<{ createdApiKeys: CreatedApiKey[] }> {
  const createdApiKeys: CreatedApiKey[] = [];

  for (const spec of SYSTEMS) {
    const keyName = `${spec.label} integration key`;
    if (!(await db.apiKey.findFirst({ where: { name: keyName } }))) {
      const generated = generateApiKey();
      await db.apiKey.create({
        data: {
          name: keyName,
          system: spec.system,
          keyPrefix: generated.keyPrefix,
          keyHash: generated.keyHash,
          scopes: spec.scopes,
          createdById: refs.users.admin.id,
        },
      });
      createdApiKeys.push({ name: keyName, key: generated.key });
    }

    const endpointName = `${spec.label} webhook`;
    if (!(await db.webhookEndpoint.findFirst({ where: { name: endpointName } }))) {
      await db.webhookEndpoint.create({
        data: {
          name: endpointName,
          system: spec.system,
          url: spec.webhookUrl,
          subscribedEvents: spec.events,
          signingSecretEnc: encryptSecret(generateWebhookSecret()),
          isActive: false,
          disabledAt: new Date(),
          disabledReason: "Placeholder URL — set the real endpoint and activate it",
          createdById: refs.users.admin.id,
        },
      });
    }

    // The demo connections belong to the default unit (Vorakai); each unit gets its own when it is connected.
    const unit = await db.businessUnit.findFirstOrThrow({ where: { isDefault: true }, select: { id: true } });
    await db.integrationSyncState.upsert({
      where: { businessUnitId_system_resource: { businessUnitId: unit.id, system: spec.system, resource: "default" } },
      create: { businessUnitId: unit.id, system: spec.system, resource: "default", lastStatus: "NEVER_RUN" },
      update: {},
    });
  }

  return { createdApiKeys };
}
