import { Warehouse } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Shown when the signed-in user has no warehouse to report on (the same card as the dashboard). */
export async function NoWarehouse() {
  const t = await getTranslations("dashboard");
  return (
    <Card className="mx-auto mt-10 max-w-lg text-center">
      <CardHeader>
        <span className="mx-auto grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
          <Warehouse className="size-6" aria-hidden />
        </span>
        <CardTitle>{t("noWarehouse.title")}</CardTitle>
        <CardDescription>{t("noWarehouse.description")}</CardDescription>
      </CardHeader>
    </Card>
  );
}
