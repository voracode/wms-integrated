import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { SecretActionForm } from "@/app/(app)/integrations/api-keys/_components/secret-action-form";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { requirePermission } from "@/lib/rbac/guards";

import { createUserAction } from "../actions";
import { UserFields } from "../user-fields";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminUsers"))("new") };
}

export default async function NewUserPage() {
  await requirePermission("users.manage");
  const t = await getTranslations("adminUsers");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription")} back={{ href: "/admin/users", label: t("title") }} />
      <SecretActionForm
        action={createUserAction}
        submitLabel={t("create")}
        cancelHref="/admin/users"
        secretTitle={t("secret.createdTitle")}
        secretDescription={t("secret.createdDescription")}
        afterSecret={
          <Button asChild>
            <Link href="/admin/users">{t("secret.backToList")}</Link>
          </Button>
        }
      >
        <UserFields editing={false} />
      </SecretActionForm>
    </div>
  );
}
