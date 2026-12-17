/**
 * AAUI-REQ-7: an Agent App draws its own tool's card in the chat when its
 * manifest binds a renderer to the tool and the call left a structured result;
 * the usual card stands in otherwise.
 * Spec: docs/specs/agent-apps/20261211_agent-app-ui.md
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderWithTamagui } from "../../test/renderWithTamagui"

const h = vi.hoisted(() => ({
  ui: { status: "loading" } as any,
  surfaces: [] as any[],
  fallbacks: [] as any[],
  cards: [] as any[],
  openWindow: vi.fn(),
}))
vi.mock("../../store/tilingStore", () => ({
  useTilingStore: (pick: (s: any) => any) => pick({ openWindow: h.openWindow }),
}))
vi.mock("./loadAppUi", () => ({ useAgentAppUi: () => h.ui }))
vi.mock("./AgentAppSurface", () => ({
  AgentAppSurface: (props: any) => {
    h.surfaces.push(props)
    return null
  },
}))
vi.mock("../mca/primitives", () => ({
  ToolCallCard: (props: any) => {
    h.cards.push(props)
    return props.children
  },
  getShortToolName: (n: string) => n.split("_").pop(),
}))
vi.mock("../mca/primitives/utils", () => ({ humanizeLabel: (s: string) => s }))

import { AgentAppToolCallRenderer, isRenderableAppCall, rendererForChatTool } from "./AgentAppToolCallRenderer"

const ui = {
  renderers: [
    { name: "strategic-view", element: "strategic-view", tools: ["get-strategic-view"] },
    { name: "run-card", element: "run-card", tools: ["create-run", "get-run"] },
  ],
}
const Fallback = (props: any) => {
  h.fallbacks.push(props)
  return null
}
const call = {
  toolCallId: "tc_1",
  toolName: "company-os_get-strategic-view",
  appId: "app_1",
  status: "completed" as const,
  input: { companyId: "c1" },
  output: "# Strategy",
  structuredContent: { company: { name: "Flowing" } },
}

describe("AAUI-REQ-7 — inline renderers", () => {
  beforeEach(() => {
    h.surfaces.length = 0
    h.fallbacks.length = 0
  })

  it("[AAUI-AC-7] the renderer is found by the tool's name without the installation prefix", () => {
    expect(rendererForChatTool(ui, "company-os_get-strategic-view")?.element).toBe("strategic-view")
    expect(rendererForChatTool(ui, "my-co_get-run")?.element).toBe("run-card")
    expect(rendererForChatTool(ui, "get-run")?.element).toBe("run-card")
    expect(rendererForChatTool(ui, "company-os_get-org-chart")).toBeUndefined()
    expect(rendererForChatTool({}, "company-os_get-run")).toBeUndefined()
  })

  it("[AAUI-AC-7] only a completed call with an app and a structured result is renderable", () => {
    expect(isRenderableAppCall(call)).toBe(true)
    expect(isRenderableAppCall({ ...call, structuredContent: undefined })).toBe(false)
    expect(isRenderableAppCall({ ...call, status: "failed" })).toBe(false)
    expect(isRenderableAppCall({ ...call, appId: undefined })).toBe(false)
  })

  it("[AAUI-AC-7] a bound tool mounts its element inline, fed the call's input and result", () => {
    h.ui = { status: "ready", app: { appId: "app_1", name: "Company OS", ui, build: "", tools: [] } }
    renderWithTamagui(<AgentAppToolCallRenderer {...call} fallback={Fallback} />)
    expect(h.fallbacks).toHaveLength(0)
    const surface = h.surfaces.at(-1)
    expect(surface.mount).toEqual({ kind: "renderer", component: "strategic-view", props: {} })
    expect(surface.toolInput).toEqual({ companyId: "c1" })
    expect(surface.toolResult).toEqual({
      isError: false,
      content: "# Strategy",
      structuredContent: { company: { name: "Flowing" } },
    })
  })

  it("[AAUI-AC-7] a tool with no renderer shows the usual card", () => {
    h.ui = { status: "ready", app: { appId: "app_1", name: "Company OS", ui, build: "", tools: [] } }
    renderWithTamagui(
      <AgentAppToolCallRenderer {...call} toolName="company-os_get-org-chart" fallback={Fallback} />,
    )
    expect(h.surfaces).toHaveLength(0)
    expect(h.fallbacks.at(-1)?.toolName).toBe("company-os_get-org-chart")
  })

  it("[AAUI-AC-7] while the UI loads, or when it fails, the usual card stands in", () => {
    for (const state of [{ status: "loading" }, { status: "error", message: "x" }, { status: "none" }]) {
      h.ui = state
      renderWithTamagui(<AgentAppToolCallRenderer {...call} fallback={Fallback} />)
    }
    expect(h.surfaces).toHaveLength(0)
    expect(h.fallbacks).toHaveLength(3)
  })
})

describe("AAUI-REQ-8 — the app's icon and its windows", () => {
  const icon = "data:image/svg+xml;base64,PHN2Zy8+"
  const ready = {
    status: "ready",
    app: {
      appId: "app_1",
      name: "Company OS",
      icon,
      ui: { ...ui, windows: [{ name: "hq", title: "Company HQ" }] },
      build: "",
      tools: [],
    },
  }

  it("[AAUI-AC-9] every card of the app's calls carries the app's icon", () => {
    h.ui = ready
    h.cards.length = 0
    renderWithTamagui(<AgentAppToolCallRenderer {...call} appIcon="/static/x.svg" fallback={Fallback} />)
    expect(h.cards.at(-1)?.iconUri).toBe(icon)
    renderWithTamagui(
      <AgentAppToolCallRenderer {...call} status="running" structuredContent={undefined} fallback={Fallback} />,
    )
    expect(h.fallbacks.at(-1)?.appIcon).toBe(icon)
  })

  it("[AAUI-AC-9] without an app icon the card keeps the one it had", () => {
    h.ui = { status: "none" }
    renderWithTamagui(<AgentAppToolCallRenderer {...call} appIcon="/static/x.svg" fallback={Fallback} />)
    expect(h.fallbacks.at(-1)?.appIcon).toBe("/static/x.svg")
  })

  it("[AAUI-AC-10] a renderer's 'see more' opens the app's window in a new tab", () => {
    h.ui = ready
    h.surfaces.length = 0
    h.openWindow.mockClear()
    renderWithTamagui(<AgentAppToolCallRenderer {...call} fallback={Fallback} />)
    const surface = h.surfaces.at(-1)
    surface.onOpenWindow("hq", { view: "strategic" })
    expect(h.openWindow).toHaveBeenCalledWith(
      "agent-app",
      { appId: "app_1", window: "hq", props: { view: "strategic" }, title: "Company HQ", appName: "Company OS" },
      true,
    )
    surface.onOpenWindow("nope", {})
    expect(h.openWindow).toHaveBeenCalledTimes(1)
  })
})
