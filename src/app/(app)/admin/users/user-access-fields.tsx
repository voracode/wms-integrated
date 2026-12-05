"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { useFormState } from "@/components/forms/action-form";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";

export interface WarehouseOption {
  id: string;
  code: string;
  name: string;
  inactive: boolean;
}

interface Props {
  roles: { value: string; label: string }[];
  /** Roles that may hold "all warehouses" (the server's rule, handed down so the two cannot drift). */
  allWarehouseRoles: readonly string[];
  warehouses: WarehouseOption[];
  defaults: { role: string; allWarehouses: boolean; warehouseIds: readonly string[]; defaultWarehouseId: string | null };
  /** An administrator cannot change their own role: it is shown, and submitted unchanged. */
  lockRole?: boolean;
}

const CHECKBOX = "mt-0.5 size-[18px] cursor-pointer rounded border-input accent-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Role and warehouse access of a user. The three controls depend on each other (the role decides whether "all
 * warehouses" may be ticked, which in turn decides what the checklist and the default warehouse offer), so they are
 * controlled: what was chosen also survives a failed submit and the form reset that follows an action.
 */
export function UserAccessFields({ roles, allWarehouseRoles, warehouses, defaults, lockRole }: Props) {
  const t = useTranslations("adminUsers");
  const tv = useTranslations("validation");
  const tStatus = useTranslations("status");
  const tCommon = useTranslations("common");
  const { state } = useFormState();
  const base = useId();

  const [role, setRole] = useState(defaults.role);
  const [allWarehouses, setAllWarehouses] = useState(defaults.allWarehouses);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(defaults.warehouseIds));
  const [defaultWarehouse, setDefaultWarehouse] = useState(defaults.defaultWarehouseId ?? "");

  const mayHoldAll = allWarehouseRoles.includes(role);
  const all = mayHoldAll && allWarehouses;
  const defaultChoices = all ? warehouses : warehouses.filter((warehouse) => picked.has(warehouse.id));
  const defaultValue = defaultChoices.some((warehouse) => warehouse.id === defaultWarehouse) ? defaultWarehouse : "";

  const toggle = (id: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const errorOf = (name: string): string | null => {
    const code = state.fieldErrors?.[name];
    if (!code) return null;
    const key = code.split(":")[0] ?? "invalidValue";
    return tv.has(key as never) ? tv(key as never) : tv("invalidValue");
  };
  const roleError = errorOf("role");
  const defaultError = errorOf("defaultWarehouseId");

  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${base}-role`} className="gap-1">
          {t("fields.role")}
          <span className="text-destructive" aria-hidden>*</span>
          <span className="sr-only">({tCommon("required")})</span>
        </Label>
        {lockRole && <input type="hidden" name="role" value={role} />}
        <NativeSelect
          id={`${base}-role`}
          name={lockRole ? undefined : "role"}
          value={role}
          onChange={(event) => setRole(event.target.value)}
          disabled={lockRole}
          aria-invalid={!!roleError}
          aria-describedby={lockRole ? `${base}-role-hint` : roleError ? `${base}-role-error` : undefined}
        >
          {roles.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
        {lockRole && (
          <p id={`${base}-role-hint`} className="text-xs text-muted-foreground">
            {t("fields.roleLocked")}
          </p>
        )}
        {roleError && (
          <p id={`${base}-role-error`} role="alert" className="text-xs font-medium text-destructive">
            {roleError}
          </p>
        )}
      </div>

      <div className="flex items-start gap-3 py-1 sm:pt-6">
        <input
          id={`${base}-all`}
          type="checkbox"
          name="allWarehouses"
          checked={all}
          disabled={!mayHoldAll}
          onChange={(event) => setAllWarehouses(event.target.checked)}
          className={CHECKBOX}
          aria-describedby={`${base}-all-hint`}
        />
        <div className="space-y-0.5">
          <Label htmlFor={`${base}-all`} className="cursor-pointer">
            {t("fields.allWarehouses")}
          </Label>
          <p id={`${base}-all-hint`} className="text-xs text-muted-foreground">
            {mayHoldAll ? t("fields.allWarehousesHint") : t("fields.allWarehousesRoleOnly")}
          </p>
        </div>
      </div>

      <fieldset className="min-w-0 space-y-3 border-0 p-0 sm:col-span-2" aria-describedby={`${base}-warehouses-hint`}>
        <legend className="text-sm font-medium">{t("fields.warehouses")}</legend>
        <p id={`${base}-warehouses-hint`} className="text-xs text-muted-foreground">
          {all ? t("fields.warehousesAll") : t("fields.warehousesHint")}
        </p>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {warehouses.map((warehouse) => {
            const id = `${base}-wh-${warehouse.id}`;
            return (
              <li key={warehouse.id} className="flex items-start gap-3 rounded-lg border p-3">
                <input
                  id={id}
                  type="checkbox"
                  name={`warehouse:${warehouse.id}`}
                  checked={!all && picked.has(warehouse.id)}
                  disabled={all}
                  onChange={(event) => toggle(warehouse.id, event.target.checked)}
                  className={CHECKBOX}
                />
                <div className="min-w-0">
                  <Label htmlFor={id} className="cursor-pointer font-mono">
                    {warehouse.code}
                  </Label>
                  <p className="text-xs break-words text-muted-foreground">
                    {warehouse.name}
                    {warehouse.inactive && ` · ${tStatus("INACTIVE")}`}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      </fieldset>

      <div className="space-y-1.5 sm:col-span-2 sm:max-w-sm">
        <Label htmlFor={`${base}-default`}>{t("fields.defaultWarehouse")}</Label>
        <NativeSelect
          id={`${base}-default`}
          name="defaultWarehouseId"
          value={defaultValue}
          onChange={(event) => setDefaultWarehouse(event.target.value)}
          aria-invalid={!!defaultError}
          aria-describedby={defaultError ? `${base}-default-error` : `${base}-default-hint`}
        >
          <option value="">{t("fields.noDefault")}</option>
          {defaultChoices.map((warehouse) => (
            <option key={warehouse.id} value={warehouse.id}>
              {warehouse.code} — {warehouse.name}
            </option>
          ))}
        </NativeSelect>
        {defaultError ? (
          <p id={`${base}-default-error`} role="alert" className="text-xs font-medium text-destructive">
            {defaultError}
          </p>
        ) : (
          <p id={`${base}-default-hint`} className="text-xs text-muted-foreground">
            {t("fields.defaultWarehouseHint")}
          </p>
        )}
      </div>
    </>
  );
}
