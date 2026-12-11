import { KeyRound, LockOpen, UserCheck, UserX } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ConfirmAction } from "@/app/(app)/integrations/api-keys/_components/confirm-action";
import { ActionForm } from "@/components/forms/action-form";
import { Notice } from "@/components/layout/notice";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { currentActor } from "@/lib/actions/actor";
import { getUserForEdit } from "@/lib/admin/users";
import { formatDateTime, formatTime } from "@/lib/datetime";
import { requirePermission } from "@/lib/rbac/guards";
import { isUuid } from "@/lib/validation";

import { resetUserPasswordAction, setUserActiveAction, unlockUserAction, updateUserAction } from "../actions";
import { UserFlags } from "../user-flags";
import { UserFields } from "../user-fields";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const BASE = "/admin/users";

async function load(idParam: string) {
  if (!isUuid(idParam)) notFound();
  const user = await getUserForEdit(await currentActor("users.manage"), idParam);
  if (!user) notFound();
  return user;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // The title carries the user's name: check access before reading anything.
  await requirePermission("users.manage");
  return { title: (await load((await params).id)).name };
}

export default async function UserPage({ params, searchParams }: Props) {
  const session = await requirePermission("users.manage");
  const [{ id }, raw, t, tRoles, locale] = await Promise.all([params, searchParams, getTranslations("adminUsers"), getTranslations("roles"), getLocale()]);
  const user = await load(id);
  const now = new Date();
  const isSelf = user.id === session.user.id;
  const locked = user.lockedUntil !== null && user.lockedUntil.getTime() > now.getTime();

  const facts: [string, string][] = [
    [t("columns.role"), tRoles(user.role)],
    ...(user.employeeCode ? ([[t("facts.employeeCode"), user.employeeCode]] as [string, string][]) : []),
    [t("facts.lastSignIn"), user.lastLoginAt ? formatDateTime(user.lastLoginAt, locale) : t("never")],
    [t("facts.passwordChanged"), user.passwordChangedAt ? formatDateTime(user.passwordChangedAt, locale) : t("never")],
    [t("facts.createdAt"), formatDateTime(user.createdAt, locale)],
  ];

  const banners: { key: string; text: string }[] = [
    ...(!user.isActive ? [{ key: "inactive", text: t("banners.inactive") }] : []),
    ...(locked && user.lockedUntil ? [{ key: "locked", text: t("banners.locked", { time: formatTime(user.lockedUntil, locale) }) }] : []),
    ...(user.mustChangePassword ? [{ key: "mustChange", text: t("banners.mustChange") }] : []),
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title={user.name}
        description={<span className="break-all">{user.email}</span>}
        back={{ href: BASE, label: t("title") }}
        actions={<UserFlags user={user} locale={locale} now={now} />}
      />
      <Notice searchParams={raw} />

      {banners.length > 0 && (
        <ul className="space-y-2">
          {banners.map((banner) => (
            <li key={banner.key} role="status" className="rounded-lg border border-warning/35 bg-warning/10 px-4 py-3 text-sm font-medium text-warning">
              {banner.text}
            </li>
          ))}
        </ul>
      )}

      <dl className="grid gap-x-8 gap-y-3 rounded-xl border bg-card p-5 sm:grid-cols-2 lg:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium break-all">{value}</dd>
          </div>
        ))}
      </dl>

      <ActionForm action={updateUserAction} hidden={{ id: user.id }} cancelHref={BASE}>
        <UserFields
          editing
          lockRole={isSelf}
          defaults={{
            email: user.email,
            name: user.name,
            employeeCode: user.employeeCode,
            phone: user.phone,
            locale: user.locale,
            role: user.role,
            allWarehouses: user.allWarehouses,
            warehouseIds: user.warehouseIds,
            allBusinessUnits: user.allBusinessUnits,
            businessUnitIds: user.businessUnitIds,
            defaultWarehouseId: user.defaultWarehouseId,
          }}
        />
      </ActionForm>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("actions.title")}</CardTitle>
          <CardDescription>{t("actions.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {locked && (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">{t("actions.unlockHint")}</p>
              <ConfirmAction
                action={unlockUserAction}
                hidden={{ id: user.id }}
                label={t("actions.unlock")}
                icon={<LockOpen aria-hidden />}
                confirmTitle={t("actions.unlockConfirmTitle")}
                confirmBody={t("actions.unlockConfirmBody", { name: user.name })}
                confirmLabel={t("actions.unlockConfirm")}
              />
            </div>
          )}

          {isSelf ? (
            <p className="text-sm text-muted-foreground">{t("actions.selfNote")}</p>
          ) : (
            <>
              <div className={locked ? "space-y-2 border-t pt-6" : "space-y-2"}>
                <p className="text-sm text-muted-foreground">{t("actions.resetHint")}</p>
                <ConfirmAction
                  action={resetUserPasswordAction}
                  hidden={{ id: user.id }}
                  label={t("actions.reset")}
                  icon={<KeyRound aria-hidden />}
                  confirmTitle={t("actions.resetConfirmTitle")}
                  confirmBody={t("actions.resetConfirmBody", { name: user.name })}
                  confirmLabel={t("actions.resetConfirm")}
                  secretTitle={t("secret.resetTitle")}
                  secretDescription={t("secret.resetDescription")}
                />
              </div>

              <div className="space-y-2 border-t pt-6">
                {user.isActive ? (
                  <>
                    <p className="text-sm text-muted-foreground">{t("actions.deactivateHint")}</p>
                    <ConfirmAction
                      action={setUserActiveAction}
                      hidden={{ id: user.id, active: "false" }}
                      label={t("actions.deactivate")}
                      icon={<UserX aria-hidden />}
                      confirmTitle={t("actions.deactivateConfirmTitle")}
                      confirmBody={t("actions.deactivateConfirmBody", { name: user.name })}
                      confirmLabel={t("actions.deactivateConfirm")}
                      destructive
                    />
                  </>
                ) : (
                  <>
                    <p className="text-sm text-muted-foreground">{t("actions.activateHint")}</p>
                    <ConfirmAction
                      action={setUserActiveAction}
                      hidden={{ id: user.id, active: "true" }}
                      label={t("actions.activate")}
                      icon={<UserCheck aria-hidden />}
                      confirmTitle={t("actions.activateConfirmTitle")}
                      confirmBody={t("actions.activateConfirmBody", { name: user.name })}
                      confirmLabel={t("actions.activateConfirm")}
                    />
                  </>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
