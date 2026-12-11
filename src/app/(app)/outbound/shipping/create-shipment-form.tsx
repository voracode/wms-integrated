"use client";

import { Tag } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";

export interface CourierOption {
  id: string;
  code: string;
  name: string;
  serviceLevels: string[];
}

interface Props {
  action: (formData: FormData) => Promise<void>;
  orderId: string;
  orderNumber: string;
  couriers: CourierOption[];
  /** The courier the customer asked for, when there is one. */
  preferredCourierId: string | null;
}

/**
 * Inline "make the label" form for one packed order: choose the courier, then one of ITS service levels
 * (the list follows the courier), and create the shipment. The server checks both again.
 */
export function CreateShipmentForm({ action, orderId, orderNumber, couriers, preferredCourierId }: Props) {
  const t = useTranslations("outbound.shipping");
  const prefix = useId();
  const initial = couriers.find((c) => c.id === preferredCourierId)?.id ?? "";
  const [courierId, setCourierId] = useState(initial);
  const levels = couriers.find((c) => c.id === courierId)?.serviceLevels ?? [];

  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <div className="w-44 space-y-1">
        <Label htmlFor={`${prefix}-courier`} className="text-xs">
          {t("courier")}
          <span className="sr-only"> ({orderNumber})</span>
        </Label>
        <NativeSelect id={`${prefix}-courier`} name="courierId" value={courierId} onChange={(event) => setCourierId(event.target.value)} required className="h-11">
          <option value="">{t("chooseCourier")}</option>
          {couriers.map((courier) => (
            <option key={courier.id} value={courier.id}>
              {courier.code} — {courier.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="w-40 space-y-1">
        <Label htmlFor={`${prefix}-service`} className="text-xs">
          {t("serviceLevel")}
          <span className="sr-only"> ({orderNumber})</span>
        </Label>
        <NativeSelect id={`${prefix}-service`} name="serviceLevel" key={courierId} defaultValue="" disabled={levels.length === 0} className="h-11">
          <option value="">{t("defaultService")}</option>
          {levels.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Button type="submit" className="min-h-11" disabled={courierId === ""}>
        <Tag aria-hidden />
        {t("createLabel")}
      </Button>
    </form>
  );
}
