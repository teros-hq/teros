/**
 * Agent App window: one window an Agent App declares in its manifest's
 * `ui.windows` (agentapps IFACE), mounted by Teros.
 *
 * @spec AAUI-REQ-6
 */

import { AppWindow } from "@tamagui/lucide-icons"
import i18n from "../../i18n"
import type { WindowTypeDefinition } from "../../services/windowRegistry"
import { lazyWithRetry } from "../../lib/lazyWithRetry"
const AgentAppWindowContent = lazyWithRetry(() =>
  import("./AgentAppWindowContent").then((m) => ({ default: m.AgentAppWindowContent })),
)

export interface AgentAppWindowProps {
  /** The installed app (Teros appId). */
  appId: string
  /** The window's name in the manifest. */
  window: string
  /** Props for the window, valid against its `propsSchema`. */
  props?: Record<string, unknown>
  /** The window's title, known when it was opened from the Launcher or the app. */
  title?: string
  /** The app's name, for the subtitle. */
  appName?: string
}

/** Stable JSON of the props, for the window's key. */
function propsKey(props: Record<string, unknown> | undefined): string {
  if (!props) return ""
  return JSON.stringify(Object.keys(props).sort().map((k) => [k, props[k]]))
}

export const agentAppWindowDefinition: WindowTypeDefinition<AgentAppWindowProps> = {
  type: "agent-app",
  audience: "user",
  displayName: "Agent App",
  icon: AppWindow,
  phIcon: "app-window",
  color: "#7A54A6",
  component: AgentAppWindowContent,

  defaultSize: { width: 1000, height: 760 },
  minSize: { width: 420, height: 320 },

  // The same view of the same app opens once.
  getKey: (props) => `${props.appId}:${props.window}:${propsKey(props.props)}`,

  getTitle: (props) => props.title ?? i18n.t("agentAppUi.windowTitle", { defaultValue: "App" }),
  getSubtitle: (props) => props.appName ?? props.appId,

  serialize: (props) => ({
    appId: props.appId,
    window: props.window,
    ...(props.props ? { props: props.props } : {}),
    ...(props.title ? { title: props.title } : {}),
    ...(props.appName ? { appName: props.appName } : {}),
  }),
  deserialize: (data) => ({
    appId: data.appId as string,
    window: data.window as string,
    props: data.props as Record<string, unknown> | undefined,
    title: data.title as string | undefined,
    appName: data.appName as string | undefined,
  }),
}
