import type { FormState } from "@/lib/form-state";

/** A setting's form answers with an error, or with `saved` (the screen stays where it is, so there is no redirect). */
export interface SettingFormState extends FormState {
  saved?: boolean;
}

export const initialSettingState: SettingFormState = { status: "idle" };

/** next-intl keys cannot contain dots: `outbound.sla.at_risk_minutes` is translated as `outbound_sla_at_risk_minutes`. */
export const settingTextId = (key: string): string => key.replaceAll(".", "_");

/** The unit of a definition as the key under `adminSettings.units`. */
export const UNIT_KEYS: Record<string, "minutes" | "days" | "percent" | "usd"> = { minutes: "minutes", days: "days", "%": "percent", USD: "usd" };
