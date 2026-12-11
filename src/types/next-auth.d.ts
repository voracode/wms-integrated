import type { DefaultSession } from "next-auth";

import type { RoleName } from "@/lib/rbac/permissions";

type AppLocaleName = "en" | "tet" | "pt" | "id";
type ThemeName = "LIGHT" | "DARK" | "SYSTEM";

interface AccessClaims {
  role: RoleName;
  locale: AppLocaleName;
  theme: ThemeName;
  /** True = may use every active warehouse. */
  allWarehouses: boolean;
  /** Explicit warehouse assignments (UserWarehouse rows). */
  warehouseIds: string[];
  /** True = may see every business unit of the group (and switch to group mode). */
  allBusinessUnits: boolean;
  /** Business units the user may see. */
  businessUnitIds: string[];
  defaultWarehouseId: string | null;
  /** Set by an administrator's reset (or a fresh account): everything but the password page is closed until it is changed. */
  mustChangePassword: boolean;
}

declare module "next-auth" {
  /** Object returned by authorize() and handed to the jwt callback. */
  interface User extends AccessClaims {
    id?: string;
  }

  interface Session {
    user: AccessClaims & { id: string } & DefaultSession["user"];
  }
}

declare module "@auth/core/jwt" {
  interface JWT extends Partial<AccessClaims> {
    uid?: string;
    /** Stamp of the password the token was issued under (see credentialStamp). */
    credential?: string;
    /** Epoch ms of the last database check of this snapshot. */
    checkedAt?: number;
    /** Epoch ms of the sign-in that created this token (for the absolute session lifetime). */
    authAt?: number;
  }
}
