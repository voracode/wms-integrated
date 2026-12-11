import { getTranslations } from "next-intl/server";

import { Field, FieldSelect } from "@/components/forms/action-form";
import { FormSection } from "@/components/forms/form-section";
import { ALL_WAREHOUSE_ROLES } from "@/lib/admin/users";
import { getDb } from "@/lib/db";
import { localeMeta, locales } from "@/i18n/config";
import { ROLES } from "@/lib/rbac/permissions";

import { UserAccessFields } from "./user-access-fields";

export interface UserDefaults {
  email?: string;
  name?: string;
  employeeCode?: string | null;
  phone?: string | null;
  locale?: string;
  role?: string;
  allWarehouses?: boolean;
  warehouseIds?: readonly string[];
  defaultWarehouseId?: string | null;
}

/**
 * The fields of the user form, shared by "new user" and "edit user". They render inside an `ActionForm` (the parent
 * supplies the form, the action and the buttons). The email is the account's identity: typed once, read-only after.
 */
export async function UserFields({ editing, defaults, lockRole }: { editing: boolean; defaults?: UserDefaults; lockRole?: boolean }) {
  const [t, tRoles, warehouses] = await Promise.all([
    getTranslations("adminUsers"),
    getTranslations("roles"),
    getDb().warehouse.findMany({ select: { id: true, code: true, name: true, isActive: true }, orderBy: [{ isActive: "desc" }, { code: "asc" }] }),
  ]);

  return (
    <>
      <FormSection title={t("sections.identity")}>
        <Field
          name="email"
          type="email"
          inputMode="email"
          label={t("fields.email")}
          required
          defaultValue={defaults?.email}
          readOnly={editing}
          maxLength={320}
          autoComplete="off"
          autoFocus={!editing}
          hint={editing ? t("fields.emailLocked") : t("fields.emailHint")}
        />
        <Field name="name" label={t("fields.name")} required defaultValue={defaults?.name} maxLength={120} autoComplete="off" autoFocus={editing} />
        <Field name="employeeCode" label={t("fields.employeeCode")} defaultValue={defaults?.employeeCode} maxLength={40} autoComplete="off" />
        <Field name="phone" type="tel" inputMode="tel" label={t("fields.phone")} defaultValue={defaults?.phone} maxLength={40} autoComplete="off" />
        <FieldSelect
          name="locale"
          label={t("fields.language")}
          required
          defaultValue={defaults?.locale ?? "en"}
          options={locales.map((locale) => ({ value: locale, label: localeMeta[locale].label }))}
        />
      </FormSection>

      <FormSection title={t("sections.access")}>
        <UserAccessFields
          roles={ROLES.map((role) => ({ value: role, label: tRoles(role) }))}
          allWarehouseRoles={ALL_WAREHOUSE_ROLES}
          warehouses={warehouses.map((warehouse) => ({ id: warehouse.id, code: warehouse.code, name: warehouse.name, inactive: !warehouse.isActive }))}
          defaults={{
            role: defaults?.role ?? "OPERATOR",
            allWarehouses: defaults?.allWarehouses ?? false,
            warehouseIds: defaults?.warehouseIds ?? [],
            defaultWarehouseId: defaults?.defaultWarehouseId ?? null,
          }}
          lockRole={lockRole}
        />
      </FormSection>
    </>
  );
}
