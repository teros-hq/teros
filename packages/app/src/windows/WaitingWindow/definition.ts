import i18n from "../../i18n"
import { lazyWithRetry } from "../../lib/lazyWithRetry"
import type { WindowTypeDefinition } from "../../services/windowRegistry"

const WaitingWindowContent = lazyWithRetry(() =>
  import("./WaitingWindowContent").then((m) => ({ default: m.WaitingWindowContent })),
)

export interface WaitingWindowProps {
  workspaceId?: string
  /** An item asked for from outside; a new number is a new request. Never saved. */
  pick?: { id: string; n: number }
}

/** @spec WAIT-REQ-3 */
export const waitingWindowDefinition: WindowTypeDefinition<WaitingWindowProps> = {
  type: "waiting",
  audience: "user",
  displayName: i18n.t("waiting.title"),
  getTitle: () => i18n.t("waiting.title"),
  component: WaitingWindowContent,
  defaultProps: {},
  icon: "🔔" as any,
  phIcon: "bell",
  color: "#F59E0B",
  defaultSize: { width: 1080, height: 720 },
  serialize: ({ workspaceId }: WaitingWindowProps) => ({ workspaceId }),
  deserialize: ({ workspaceId }: WaitingWindowProps) => ({ workspaceId }),
} as any
