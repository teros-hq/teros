/**
 * The surface an Agent App's UI runs in on the web: an iframe with an opaque
 * origin (`sandbox="allow-scripts"`, no `allow-same-origin`) whose document
 * Teros writes from the verified build, with the manifest's CSP. Teros
 * answers the UI Bridge with `createBridgeHost`: tool calls go through
 * `app.execute-tool` with a `ui` origin, theme tokens come from the Teros
 * palette.
 *
 * A window fills its pane. A renderer (AAUI-REQ-7) sits inline on a tool's
 * card: it gets the call's input and result over the bridge, and its frame
 * takes the height the UI reports with `aa.size`, up to a cap.
 *
 * @spec AAUI-REQ-3, AAUI-REQ-5, AAUI-REQ-6, AAUI-REQ-7, AAWORK-REQ-5
 */

import React, { useEffect, useMemo, useRef, useState } from "react"
import { View } from "react-native"
import {
  createBridgeHost,
  createSurfaceDocument,
  type BridgeHost,
  type BridgeHostOptions,
} from "@agentapps/ui-runtime-web"
import { parseWorkLink } from "@teros/shared"
import i18n from "../../i18n"
import { useColors, useMcaTheme } from "../mca/primitives/useColors"
import { getTerosClient } from "../../services/terosClientSingleton"
import { backendUrl } from "../../config/runtime"
import { hostSurfaceCsp } from "./hostCsp"
import { loadTerosFontFaces, terosUiTokens } from "./tokens"
import type { AgentAppSurfaceProps } from "./types"

type UiToolResult = Awaited<ReturnType<BridgeHostOptions["callTool"]>>

/** Run a tool of the app for its UI and answer it in the bridge's shape. @spec AAUI-REQ-3 */
export async function callToolForUi(
  appId: string,
  name: string,
  args: Record<string, unknown>,
  origin: { mount?: string; component?: string },
): Promise<UiToolResult> {
  try {
    const res = await getTerosClient().app.executeTool(appId, name, args, undefined, {
      kind: "ui",
      ...origin,
    })
    const text =
      res.content ?? (typeof res.result === "string" ? res.result : JSON.stringify(res.result ?? null))
    if (!res.success) {
      return { isError: true, content: text, error: { code: "host_error", message: text } }
    }
    return {
      isError: false,
      content: text,
      structuredContent: res.structuredContent !== undefined ? res.structuredContent : res.result,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { isError: true, error: { code: "host_error", message } }
  }
}

/** A renderer starts this tall and never grows past the cap (px). @spec AAUI-REQ-7 */
export const RENDERER_INITIAL_HEIGHT = 120
export const RENDERER_MAX_HEIGHT = 480

export function AgentAppSurface({ app, mount, onOpenWindow, onOpenWork, covered, toolInput, toolResult }: AgentAppSurfaceProps) {
  const inline = mount.kind === "renderer"
  const [height, setHeight] = useState(RENDERER_INITIAL_HEIGHT)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const host = useRef<BridgeHost | null>(null)
  const c = useColors()
  const theme = useMcaTheme()
  // The Teros fonts reach the frame as data: URIs, once read; until then the
  // kit falls back to the system stack, and the change arrives as aa.contextChanged.
  const [fontFaces, setFontFaces] = useState<Awaited<ReturnType<typeof loadTerosFontFaces>>>([])
  useEffect(() => {
    let alive = true
    void loadTerosFontFaces().then((faces) => {
      if (alive) setFontFaces(faces)
    })
    return () => {
      alive = false
    }
  }, [])
  const tokens = useMemo(() => terosUiTokens(c, theme, fontFaces), [c, theme, fontFaces])

  // The latest values the bridge reads, without re-creating it.
  const live = useRef({ tokens, theme, onOpenWindow, onOpenWork, toolInput, toolResult })
  live.current = { tokens, theme, onOpenWindow, onOpenWork, toolInput, toolResult }

  // The document depends only on the build and CSP: a theme change is sent
  // over the bridge, not by reloading the frame.
  const srcDoc = useMemo(
    () =>
      createSurfaceDocument({
        build: app.build,
        // AAUI-REQ-9: Teros's own images (agents' avatars) may be shown.
        csp: hostSurfaceCsp(app.ui.csp, backendUrl()),
        background: live.current.tokens.colors.background,
        lang: i18n.language?.slice(0, 2) || "en",
      }),
    [app.build, app.ui.csp],
  )

  useEffect(() => {
    const post: BridgeHostOptions["post"] = (message) => {
      frame.current?.contentWindow?.postMessage(message, "*")
    }
    const bridge = createBridgeHost({
      appId: app.appId,
      installationId: app.appId,
      mount,
      post,
      tools: app.tools,
      kitMajors: [1],
      getTokens: () => live.current.tokens,
      getContext: () => ({
        theme: live.current.theme,
        locale: i18n.language || "en",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        displayMode: inline ? "inline" : "fullscreen",
        availableDisplayModes: [inline ? "inline" : "fullscreen"],
        containerDimensions: {
          width: frame.current?.clientWidth,
          height: frame.current?.clientHeight,
        },
        platform: "web",
      }),
      callTool: (name, args, origin) =>
        callToolForUi(app.appId, name, args, { mount: origin.mount, component: origin.component }),
      confirm: async (request) =>
        globalThis.confirm?.(
          i18n.t("agentAppUi.confirmTool", {
            defaultValue: "{{app}} wants to run “{{tool}}”. Allow it?",
            app: app.name,
            tool: request.tool.name,
          }),
        ) ?? false,
      openWindow: (name, props) => live.current.onOpenWindow?.(name, props),
      openLink: (url) => {
        // AAWORK-REQ-5: Teros shows its own tasks and decisions over the app.
        const work = parseWorkLink(url)
        if (work?.workspaceId === app.workspaceId && live.current.onOpenWork) {
          live.current.onOpenWork(work)
          return
        }
        if (/^https?:\/\//i.test(url)) globalThis.open?.(url, "_blank", "noopener,noreferrer")
      },
      log: (level, message) => {
        if (level === "error") console.error(`[agent-app-ui ${app.appId}]`, message)
      },
      onSize: ({ height: reported }) => {
        if (!inline) return
        setHeight(Math.max(1, Math.min(RENDERER_MAX_HEIGHT, Math.ceil(reported))))
      },
    })
    host.current = bridge
    // Queued until the UI says aa.ready (IFACE-REQ-12).
    if (live.current.toolInput) bridge.sendToolInput(live.current.toolInput)
    if (live.current.toolResult) bridge.sendToolResult(live.current.toolResult)

    // Only this frame's messages reach its bridge (IFACE-REQ-18).
    const onMessage = (event: MessageEvent) => {
      if (event.source && event.source === frame.current?.contentWindow) bridge.receive(event.data)
    }
    window.addEventListener("message", onMessage)
    return () => {
      window.removeEventListener("message", onMessage)
      void bridge.teardown(500)
      host.current = null
    }
    // A new mount or build is a new surface.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.appId, app.build, mount.component, JSON.stringify(mount.props)])

  // Theme changes reach the UI as aa.contextChanged.
  useEffect(() => {
    if (host.current?.connected) host.current.sendContextChanged()
  }, [tokens, theme])

  // A result that arrives after the mount (a live call completing) is sent then.
  useEffect(() => {
    if (toolResult) host.current?.sendToolResult(toolResult)
  }, [toolResult])

  // Back in the app, its UI gets the window's focus event and reads again. @spec AAWORK-REQ-6
  const wasCovered = useRef(false)
  useEffect(() => {
    if (wasCovered.current && !covered) frame.current?.focus()
    wasCovered.current = !!covered
  }, [covered])

  return (
    <View style={inline ? { width: "100%", height } : { flex: 1, minHeight: 0 }}>
      {React.createElement("iframe", {
        ref: frame,
        title: `${app.name}: ${mount.component}`,
        srcDoc,
        sandbox: "allow-scripts",
        referrerPolicy: "no-referrer",
        style: inline
          ? { border: "none", width: "100%", height, display: "block", background: "transparent" }
          : { border: "none", width: "100%", height: "100%", flex: 1, background: tokens.colors.background },
        "data-testid": `agent-app-surface-${mount.component}`,
      })}
    </View>
  )
}
