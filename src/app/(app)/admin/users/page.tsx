import { Plus, Users } from "lucide-react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";

import { ListToolbar } from "@/components/data/list-toolbar";
import { Pagination } from "@/components/data/pagination";
import { SortHeader } from "@/components/data/sort-header";
import { EmptyState } from "@/components/layout/empty-state";
import { Notice } from "@/components/layout/notice";
import { PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { currentActor } from "@/lib/actions/actor";
import { listUsers, USER_LIST_CONFIG } from "@/lib/admin/users";
import { formatDateTime } from "@/lib/datetime";
import { clampPage, parseListParams, type RawSearchParams } from "@/lib/list-params";
import { requirePermission } from "@/lib/rbac/guards";
import { ROLES } from "@/lib/rbac/permissions";

import { UserFlags } from "./user-flags";

const BASE = "/admin/users";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminUsers"))("title") };
}

export default async function UsersPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  await requirePermission("users.manage");
  const raw = await searchParams;
  const [t, tc, tStatus, tRoles, locale, actor, tu] = await Promise.all([
    getTranslations("adminUsers"),
    getTranslations("common"),
    getTranslations("status"),
    getTranslations("roles"),
    getLocale(),
    currentActor("users.manage"),
    getTranslations("units"),
  ]);

  const parsed = parseListParams(raw, USER_LIST_CONFIG);
  // The page is clamped once the total is known (a deactivation or filter can leave the requested page past the end).
  const first = await listUsers(actor, parsed);
  const params = { ...parsed, page: clampPage(parsed.page, first.total, parsed.pageSize) };
  const { rows, total } = params.page === parsed.page ? first : await listUsers(actor, params);
  const now = new Date();

  const sort = (label: string, field: string) => <SortHeader label={label} field={field} basePath={BASE} params={params} config={USER_LIST_CONFIG} />;
  const filtered = !!params.q || !!params.filters.role || !!params.filters.status;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHero
        title={t("title")}
        description={t("description")}
        actions={
          // The banner is dark, so its button is the light secondary one.
          <Button asChild variant="secondary">
            <Link href={`${BASE}/new`}>
              <Plus aria-hidden />
              {t("new")}
            </Link>
          </Button>
        }
      />
      <Notice searchParams={raw} />

      <Card className="dash-rise gap-0 overflow-hidden py-0 [--i:1]">
        <div className="border-b p-4">
          <ListToolbar
            placeholder={t("searchPlaceholder")}
            filters={[
              { name: "role", label: t("role"), options: ROLES.map((role) => ({ value: role, label: tRoles(role) })) },
              {
                name: "status",
                label: tc("status"),
                options: [
                  { value: "active", label: tStatus("ACTIVE") },
                  { value: "inactive", label: tStatus("INACTIVE") },
                ],
              },
            ]}
          />
        </div>

        {rows.length === 0 ? (
          <EmptyState icon={Users} title={filtered ? tc("noResults") : t("empty")} description={filtered ? undefined : t("emptyHint")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {sort(t("columns.name"), "name")}
                {sort(t("columns.email"), "email")}
                {sort(t("columns.role"), "role")}
                <TableHead>{tu("units")}</TableHead>
                <TableHead>{t("columns.warehouses")}</TableHead>
                {sort(t("columns.lastSignIn"), "lastLoginAt")}
                <TableHead>{t("columns.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((user) => (
                <TableRow key={user.id}>
                  <TableCell>
                    <Link href={`${BASE}/${user.id}`} className="font-medium text-primary hover:underline">
                      {user.name}
                    </Link>
                    {user.employeeCode && <span className="ml-2 font-mono text-xs text-muted-foreground">{user.employeeCode}</span>}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{user.email}</TableCell>
                  <TableCell>{tRoles(user.role)}</TableCell>
                  <TableCell className="max-w-40 truncate font-mono text-xs">
                    {user.allBusinessUnits ? <span className="font-sans text-sm">{tu("allUnits")}</span> : user.businessUnits.length > 0 ? user.businessUnits.join(", ") : <span className="font-sans text-sm text-muted-foreground">{tu("noUnits")}</span>}
                  </TableCell>
                  <TableCell className="max-w-56 truncate font-mono text-xs">
                    {user.allWarehouses ? <span className="font-sans text-sm">{t("allWarehouses")}</span> : user.warehouses.length > 0 ? user.warehouses.join(", ") : <span className="font-sans text-sm text-muted-foreground">{t("noWarehouses")}</span>}
                  </TableCell>
                  <TableCell className="tabular text-muted-foreground">{user.lastLoginAt ? formatDateTime(user.lastLoginAt, locale) : t("never")}</TableCell>
                  <TableCell>
                    <UserFlags user={user} locale={locale} now={now} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pagination total={total} basePath={BASE} params={params} config={USER_LIST_CONFIG} />
      </Card>
    </div>
  );
}
