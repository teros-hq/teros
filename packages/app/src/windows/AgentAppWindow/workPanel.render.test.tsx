/**
 * A task or a decision of Teros over an app's window, opened by a link inside
 * the app. The bridge, the decision card and the task panel are stood in for;
 * the app's surface and the window are the real ones.
 *
 * Spec: docs/specs/agent-apps/20261213_agent-app-live-work.md
 */
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderWithTamagui } from "../../test/renderWithTamagui"

const h = vi.hoisted(() => ({
  bridges: [] as any[],
  cards: [] as any[],
  panels: [] as any[],
  openWindow: vi.fn(),
  app: {
    appId: "app_cos",
    name: "Company OS",
    workspaceId: "work_a",
    ui: { windows: [{ name: "hq", title: "Company HQ" }] },
    build: "",
    tools: [],
  },
}))
vi.mock("@agentapps/ui-runtime-web", () => ({
  createSurfaceDocument: () => "<!doctype html>",
  createBridgeHost: (options: any) => {
    h.bridges.push(options)
    return { connected: false, receive: () => {}, teardown: async () => {}, sendContextChanged: () => {} }
  },
}))
vi.mock("../../components/agent-app-ui/AgentAppSurface", async () =>
  vi.importActual("../../components/agent-app-ui/AgentAppSurface.web"),
)
vi.mock("../../components/agent-app-ui/loadAppUi", () => ({
  useAgentAppUi: () => ({ status: "ready", app: h.app }),
}))
vi.mock("../../store/tilingStore", () => {
  const state = { openWindow: h.openWindow }
  return { useTilingStore: Object.assign((pick: (s: any) => any) => pick(state), { getState: () => state }) }
})
vi.mock("../../components/decisions/LazyDecisionCard", () => ({
  LazyDecisionCard: (props: any) => {
    h.cards.push(props)
    return <div data-testid="decision" />
  },
}))
vi.mock("../TodoWindow/data/useTodoApp", () => ({ useTodoApp: () => ({ appId: "app_tasks", status: "ready" }) }))
vi.mock("../TodoWindow/scope/openTasks", () => ({ openTasks: vi.fn() }))
vi.mock("../TodoWindow/scope/TaskPanel", () => ({
  PANEL_FULL_BELOW: 860,
  PANEL_WIDTH: 400,
  TaskPanel: (props: any) => {
    h.panels.push(props)
    return <button type="button" data-testid="task" onClick={props.onClose} />
  },
}))

import { AgentAppWindowContent } from "./AgentAppWindowContent"

describe("AAWORK-REQ-5 — a task or a decision over the app's window", () => {
  const browser = vi.fn()
  beforeEach(() => {
    cleanup()
    h.bridges.length = h.cards.length = h.panels.length = 0
    browser.mockClear()
    globalThis.open = browser as never
  })
  const open = () => renderWithTamagui(<AgentAppWindowContent windowId="win_1" appId="app_cos" window="hq" />)
  const follow = (url: string) => act(async () => void h.bridges[0].openLink(url))
  const frame = (container: HTMLElement) => container.querySelector("iframe")

  it("[AAWORK-AC-5] a decision opens its card over the app, and closing leaves the app as it was", async () => {
    const { container, findByTestId, queryByTestId, getByTestId } = open()
    const before = frame(container)
    await follow("https://teros.test/workspace/work_a?decision=dec_1")
    await findByTestId("decision")
    expect(h.cards.at(-1)).toMatchObject({ workspaceId: "work_a", decisionId: "dec_1", place: "window" })
    fireEvent.click(getByTestId("work-panel-close"))
    await waitFor(() => expect(queryByTestId("decision")).toBeNull())
    // The same frame, never reloaded.
    expect(frame(container)).toBe(before)
    expect(h.bridges).toHaveLength(1)
    // Its UI has the focus again, and reads what was answered.
    expect(document.activeElement).toBe(before)
    expect(browser).not.toHaveBeenCalled()
  })

  it("[AAWORK-AC-5] a task opens the task panel, which moves between tasks inside", async () => {
    const { findByTestId, getByTestId, queryByTestId } = open()
    await follow("https://teros.test/workspace/work_a?task=node_1")
    await findByTestId("task")
    expect(h.panels.at(-1)).toMatchObject({ appId: "app_tasks", workspaceId: "work_a", nodeId: "node_1" })
    act(() => h.panels.at(-1).onNavigate("node_2"))
    expect(h.panels.at(-1).nodeId).toBe("node_2")
    fireEvent.click(getByTestId("task"))
    await waitFor(() => expect(queryByTestId("task")).toBeNull())
  })

  it("[AAWORK-AC-5] another workspace's link opens no panel, and any other link a browser tab", async () => {
    const { queryByTestId } = open()
    await follow("https://teros.test/workspace/work_b?decision=dec_1")
    await follow("https://owning.pro/en/pricing")
    expect(queryByTestId("work-panel")).toBeNull()
    expect(browser.mock.calls.map(([url]) => url)).toEqual([
      "https://teros.test/workspace/work_b?decision=dec_1",
      "https://owning.pro/en/pricing",
    ])
  })

  it("[AAWORK-AC-6] the bridge gives the app no way to answer or to touch the panel", () => {
    open()
    const given = Object.keys(h.bridges[0]).filter((k) => typeof h.bridges[0][k] === "function")
    expect(given.sort()).toEqual([
      "callTool",
      "confirm",
      "getContext",
      "getTokens",
      "log",
      "onSize",
      "openLink",
      "openWindow",
      "post",
    ])
  })
})
