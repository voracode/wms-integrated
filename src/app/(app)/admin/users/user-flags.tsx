import { getTranslations } from "next-intl/server";

import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatTime } from "@/lib/datetime";
import { TONE_CLASSES } from "@/lib/status-tone";
import { cn } from "@/lib/utils";

interface Flags {
  isActive: boolean;
  lockedUntil: Date | null;
  mustChangePassword: boolean;
}

/** Active / inactive plus the two things an administrator needs to notice: a locked account and a password still to be chosen. */
export async function UserFlags({ user, locale, now }: { user: Flags; locale: string; now: Date }) {
  const t = await getTranslations("adminUsers.flags");
  const locked = user.lockedUntil !== null && user.lockedUntil.getTime() > now.getTime();
  const flag = cn("font-medium whitespace-nowrap", TONE_CLASSES.warning);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <StatusBadge status={user.isActive ? "ACTIVE" : "INACTIVE"} />
      {locked && user.lockedUntil && (
        <Badge variant="outline" className={flag}>
          {t("lockedUntil", { time: formatTime(user.lockedUntil, locale) })}
        </Badge>
      )}
      {user.mustChangePassword && (
        <Badge variant="outline" className={flag}>
          {t("mustChange")}
        </Badge>
      )}
    </div>
  );
}
