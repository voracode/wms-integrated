import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { requirePermission } from "@/lib/rbac/guards";

import { SecretActionForm } from "../_components/secret-action-form";
import { createApiKeyAction } from "../actions";
import { ApiKeyFields } from "../api-key-fields";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("hubAdmin"))("keys.new") };
}

export default async function NewApiKeyPage() {
  await requirePermission("integrations.manage");
  const t = await getTranslations("hubAdmin");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("keys.new")} description={t("keys.newDescription")} back={{ href: "/integrations/api-keys", label: t("keys.title") }} />
      <SecretActionForm
        action={createApiKeyAction}
        submitLabel={t("keys.create")}
        cancelHref="/integrations/api-keys"
        secretTitle={t("keys.issuedTitle")}
        secretDescription={t("keys.issuedDescription")}
        afterSecret={
          <Button asChild>
            <Link href="/integrations/api-keys">{t("keys.backToList")}</Link>
          </Button>
        }
      >
        <ApiKeyFields editing={false} />
      </SecretActionForm>
    </div>
  );
}
