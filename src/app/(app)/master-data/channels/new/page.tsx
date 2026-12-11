import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/layout/page-header";
import { requirePermission } from "@/lib/rbac/guards";
import { can } from "@/lib/rbac/permissions";

import { createChannelAction } from "../actions";
import { ChannelForm } from "../channel-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("channels"))("new") };
}

export default async function NewChannelPage() {
  const session = await requirePermission("masterdata.manage");
  const t = await getTranslations("channels");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("new")} description={t("newDescription")} back={{ href: "/master-data/channels", label: t("title") }} />
      <ChannelForm action={createChannelAction} canSetFulfilment={can(session.user.role, "finance.manage")} />
    </div>
  );
}
