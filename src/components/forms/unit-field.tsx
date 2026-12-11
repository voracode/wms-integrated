import { getTranslations } from "next-intl/server";

import { Field, FieldSelect } from "@/components/forms/action-form";
import { getUnitScope } from "@/lib/unit-context";

/**
 * The business unit a record belongs to, on its form.
 *
 * - Editing (`locked`): shown read-only; a record never changes unit from its form.
 * - Creating with one unit selected: shown read-only and sent as a hidden value, so the record lands in the unit the
 *   form showed even if the unit is switched in another tab meanwhile. The server checks it against the user's access.
 * - Creating in group mode: a required choice between the units the user may see.
 */
export async function UnitField({ locked, className }: { locked?: { code: string; name: string }; className?: string }) {
  const t = await getTranslations("units");
  const label = (u: { code: string; name: string }) => `${u.code} — ${u.name}`;

  if (locked) return <Field name="businessUnitName" label={t("unit")} defaultValue={label(locked)} readOnly className={className} />;

  const scope = await getUnitScope();
  if (scope.current) {
    return (
      <>
        <input type="hidden" name="businessUnitId" value={scope.current.id} />
        <Field name="businessUnitName" label={t("unit")} defaultValue={label(scope.current)} readOnly hint={t("unitFromSwitcher")} className={className} />
      </>
    );
  }
  return (
    <FieldSelect
      name="businessUnitId"
      label={t("unit")}
      required
      options={scope.available.map((u) => ({ value: u.id, label: label(u) }))}
      emptyLabel={t("chooseUnit")}
      hint={t("unitGroupModeHint")}
      className={className}
    />
  );
}
