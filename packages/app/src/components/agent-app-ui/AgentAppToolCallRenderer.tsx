/**
 * An Agent App tool's card in the chat, drawn by the app itself: when the
 * app's manifest binds a renderer to the tool and the call left a structured
 * result, the renderer's element is mounted inline on the card and gets the
 * call's input and result over the UI Bridge. Otherwise — no UI, no renderer
 * for this tool, the UI not loaded yet or failing — the card Teros would draw
 * anyway stands in.
 *
 * @spec AAUI-REQ-7
 */

import { useCallback, useMemo } from "react"
import { getShortToolName, ToolCallCard } from "../mca/primitives"
import { humanizeLabel } from "../mca/primitives/utils"
import type { ToolCallRendererComponent, ToolCallRendererProps } from "../mca/types"
import { AgentAppSurface } from "./AgentAppSurface"
import { useAgentAppUi } from "./loadAppUi"
import type { SurfaceToolResult } from "./types"
import type { AppUiManifest } from "../../services/AppApi"
import { useTilingStore } from "../../store/tilingStore"

/**
 * The renderer the manifest binds to a tool. In the chat a tool's name carries
 * the installation's prefix (`company-os_get-org-chart`); the manifest names
 * the app's own tool (`get-org-chart`).
 */
export function rendererForChatTool(
  ui: Pick<AppUiManifest, "renderers">,
  toolName: string,
): { name: string; element: string } | undefined {
  return ui.renderers?.find((r) => r.tools.some((t) => t === toolName || toolName.endsWith(`_${t}`)))
}

/** Whether a tool call is one an app's renderer may draw: done, with a structured result. */
export function isRenderableAppCall(tool: {
  appId?: string
  status: string
  structuredContent?: unknown
}): tool is { appId: string; status: "completed"; structuredContent: unknown } {
  return Boolean(tool.appId) && tool.status === "completed" && tool.structuredContent !== undefined
}

export function AgentAppToolCallRenderer({
  fallback: Fallback,
  ...props
}: ToolCallRendererProps & { appId: string; fallback: ToolCallRendererComponent }) {
  const state = useAgentAppUi(props.appId)
  const openWindow = useTilingStore((s) => s.openWindow)
  const app = state.status === "ready" ? state.app : null
  // The app's own icon on every card of its calls (AAUI-REQ-8).
  const appIcon = app?.icon ?? props.appIcon
  const renderer =
    app && isRenderableAppCall(props) ? rendererForChatTool(app.ui, props.toolName) : undefined
  const toolResult = useMemo<SurfaceToolResult>(
    () => ({ isError: false, content: props.output, structuredContent: props.structuredContent }),
    [props.output, props.structuredContent],
  )
  const mount = useMemo(
    () => (renderer ? { kind: "renderer" as const, component: renderer.element, props: {} } : null),
    [renderer?.element],
  )
  // "See more": a renderer opens one of its app's windows in a new tab.
  const onOpenWindow = useCallback(
    (name: string, nextProps: Record<string, unknown>) => {
      const declared = app?.ui.windows?.find((w) => w.name === name)
      if (!app || !declared) return
      openWindow(
        "agent-app",
        { appId: app.appId, window: name, props: nextProps, title: declared.title, appName: app.name },
        true,
      )
    },
    [app, openWindow],
  )

  if (!app || !mount) return <Fallback {...props} appIcon={appIcon} />

  return (
    <ToolCallCard
      status={props.status}
      description={humanizeLabel(getShortToolName(props.toolName))}
      appName={app.name}
      iconUri={appIcon}
      defaultExpanded
      animateExpand
    >
      <AgentAppSurface
        app={app}
        mount={mount}
        toolInput={props.input}
        toolResult={toolResult}
        onOpenWindow={onOpenWindow}
      />
    </ToolCallCard>
  )
}
