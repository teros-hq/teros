/**
 * Profile Window Type Definition
 *
 * User profile window with personal information and settings.
 */

import { User } from "@tamagui/lucide-icons"
import i18n from "../../i18n"
import type { WindowTypeDefinition } from "../../services/windowRegistry"
import { lazyWithRetry } from "../../lib/lazyWithRetry"
import type { CloudProfileMode } from "../../cloud/ProfileExtras"
const ProfileWindowContent = lazyWithRetry(() =>
  import("./ProfileWindowContent").then((m) => ({ default: m.ProfileWindowContent })),
)

export interface ProfileWindowProps {
  /** Callback to log out */
  onLogout?: () => void
  initialMode?: "view" | "edit" | CloudProfileMode
}

export const profileWindowDefinition: WindowTypeDefinition<ProfileWindowProps> = {
  type: "profile",
  audience: "user",
  displayName: "Profile",
  icon: User,
  phIcon: "user-circle",
  color: "#C75450",
  component: ProfileWindowContent,

  defaultSize: { width: 480, height: 600 },
  minSize: { width: 360, height: 400 },

  getTitle: () => i18n.t("profile.title"),

  serialize: () => ({}),
  deserialize: () => ({}),
}
