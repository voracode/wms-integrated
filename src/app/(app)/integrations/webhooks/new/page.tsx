import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { requirePermission } from "@/lib/rbac/guards";

import { SecretActionForm } from "../../api-keys/_components/secret-action-form";
import { createEndpointAction } from "../actions";
import { EndpointFields } from "../endpoint-fields";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("hubAdmin"))("webhooks.new") };
}

export default async function NewEndpointPage() {
  await requirePermission("integrations.manage");
  const t = await getTranslations("hubAdmin");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("webhooks.new")} description={t("webhooks.newDescription")} back={{ href: "/integrations/webhooks", label: t("webhooks.title") }} />
      <SecretActionForm
        action={createEndpointAction}
        submitLabel={t("webhooks.create")}
        cancelHref="/integrations/webhooks"
        secretTitle={t("webhooks.issuedTitle")}
        secretDescription={t("webhooks.issuedDescription")}
        afterSecret={
          <Button asChild>
            <Link href="/integrations/webhooks">{t("webhooks.backToList")}</Link>
          </Button>
        }
      >
        <EndpointFields editing={false} />
      </SecretActionForm>
    </div>
  );
}
