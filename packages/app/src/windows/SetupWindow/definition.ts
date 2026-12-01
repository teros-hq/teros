import { Wrench } from "@tamagui/lucide-icons"
import i18n from "../../i18n"
import { lazyWithRetry } from "../../lib/lazyWithRetry"
import type { WindowTypeDefinition } from "../../services/windowRegistry"

const SetupWindowContent = lazyWithRetry(() =>
  import("./SetupWindowContent").then((m) => ({ default: m.SetupWindowContent })),
)

export type SetupWindowProps = {
  focus?: string
  page?: string
}

export const setupWindowDefinition: WindowTypeDefinition<SetupWindowProps> = {
  type: "setup",
  audience: "admin",
  edition: "self-hosted",
  displayName: "Setup",
  icon: Wrench,
  phIcon: "wrench",
  color: "#6F27FF",
  component: SetupWindowContent,
  defaultSize: { width: 860, height: 760 },
  minSize: { width: 420, height: 400 },
  isLauncher: true,
  getKey: () => "setup",
  allowMultiple: false,
  getTitle: () => i18n.t("windows.setup"),
  getSubtitle: () => i18n.t("windows.setupSub"),
  serialize: (props) => ({ focus: props.focus, page: props.page }),
  deserialize: (data) => ({ focus: data.focus, page: data.page }),
}
