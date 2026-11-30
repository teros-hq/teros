import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../../../tamagui.config"
import type { TerminalSession } from "../../../../windows/TerminalWindow/terminalSessions"

const world = vi.hoisted(() => ({
  calls: [] as Array<[string, string, unknown]>,
  opened: [] as Array<[unknown, string, unknown]>,
  sessions: [] as unknown[],
  role: "owner" as string,
  me: "u_me",
}))

vi.mock("../../../../services/terosClientSingleton", () => ({
  getTerosClient: () => ({
    send: async (to: string, action: string, data: unknown) => {
      world.calls.push([to, action, data])
      return { ok: true }
    },
  }),
}))
vi.mock("../../../../windows/TerminalWindow/terminalSessions", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  useTerminalSessions: () => ({ sessions: world.sessions, loaded: true, error: null }),
  showTerminalSession: () => {},
}))
vi.mock("expo-router", () => ({ router: { replace: () => {} } }))
vi.mock("../../../needsYou/openTerminalNeed", () => ({
  openTerminalNeed: async (workspaceId: unknown, terminalId: string, mode?: unknown) => {
    world.opened.push([workspaceId, terminalId, mode ?? "tab"])
  },
}))
vi.mock("../../../../store/workspaceStore", () => {
  const state = () => ({ activeWorkspaceId: "w1" })
  const useWorkspaceStore = Object.assign((sel: (s: unknown) => unknown) => sel(state()), {
    getState: state,
    subscribe: () => () => {},
  })
  return { useWorkspaceStore }
})
vi.mock("../../../../store/tilingStore", () => ({
  useTilingStore: {
    getState: () => ({ layoutRestoredForWorkspace: "w1", restoreGeneration: 0 }),
    subscribe: () => () => {},
  },
}))
vi.mock("../../../../store/navbarStore", () => ({
  useNavbarStore: (sel: (s: unknown) => unknown) =>
    sel({ workspaces: [{ workspaceId: "w1", role: world.role }] }),
}))
vi.mock("../../../../store/authStore", () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { userId: world.me } }),
}))
vi.mock("../../DefaultToolCallRenderer", () => ({ DefaultToolCallRenderer: () => null }))

import { ToolCallAuthorContext } from "../../types"
import { TerminalToolCallRenderer } from "./TerminalRenderer"

const request = { agent: { id: "agent_atlas", name: "Atlas" }, reason: "run the tests", at: 20 }
const session = (extra: Partial<TerminalSession> = {}): TerminalSession => ({
  terminalId: "t1",
  title: "Shell 1",
  kind: "shell",
  command: "bash",
  pinned: true,
  persistent: true,
  createdBy: "u_me",
  createdAt: "2026-11-10T10:00:00.000Z",
  lastActivity: "2026-11-10T10:00:00.000Z",
  cols: 80,
  rows: 24,
  agentState: null,
  viewers: 0,
  watchers: [],
  driver: { kind: "human", id: "u_me", name: "Me", since: 0 },
  agentControl: false,
  wheelRequest: request,
  ...extra,
})

function renderCall(props: Record<string, unknown> = {}) {
  const all = {
    toolCallId: "c1",
    toolName: "mca_teros_terminal_terminal-request-control",
    status: "running",
    input: { terminalId: "t1" },
    ...props,
  } as unknown as Parameters<typeof TerminalToolCallRenderer>[0]
  return render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <ToolCallAuthorContext.Provider value={{ name: "Atlas Prime", agentId: "agent_atlas", at: 10 }}>
        <TerminalToolCallRenderer {...all} />
      </ToolCallAuthorContext.Provider>
    </TamaguiProvider>,
  )
}

beforeEach(() => {
  world.calls = []
  world.opened = []
  world.sessions = [session()]
  world.role = "owner"
  world.me = "u_me"
})

describe("a terminal tool call in the chat is the standard tool row, plus Open", () => {
  it("[TOM-AC-19] a call that opened or shows a live session offers Open and Float, which open that session", async () => {
    renderCall({
      toolName: "mca_teros_terminal_terminal-create",
      status: "completed",
      input: {},
      output: "Opened shell session t1. The user can watch it in its own Terminal window.",
    })
    fireEvent.click(screen.getByTestId("terminal-call-open"))
    fireEvent.click(screen.getByTestId("terminal-call-float"))
    await waitFor(() => expect(world.opened).toHaveLength(2))
    expect(world.opened).toEqual([
      ["w1", "t1", "tab"],
      ["w1", "t1", "float"],
    ])
  })

  it("[TOM-AC-19] a hand-over in any call's result offers Open for its session; the step itself is in the needs-you inbox", () => {
    renderCall({
      toolName: "terminal-run",
      status: "completed",
      input: { terminalId: "t1" },
      output: 'Still running. A person has to act here, outside the terminal (t1: "copy the code").',
    })
    expect(screen.getByTestId("terminal-call-open")).toBeTruthy()
    expect(screen.queryByTestId("terminal-need-handover")).toBeNull()
  })

  it("[TOM-AC-19] a control request in the chat is answered from the inbox: the row offers Open, no Allow here", () => {
    renderCall({ status: "completed" })
    expect(screen.getByTestId("terminal-call-open")).toBeTruthy()
    expect(screen.queryByText("Allow")).toBeNull()
  })

  it("[TOM-AC-19] no Open for a session that has ended, for an unfinished call, or for a plain command run", () => {
    world.sessions = []
    const ended = renderCall({ toolName: "terminal-create", status: "completed", output: "Opened shell session t1." })
    expect(screen.queryByTestId("terminal-call-open")).toBeNull()
    ended.unmount()
    world.sessions = [session()]
    const running = renderCall({ toolName: "terminal-create", status: "running", input: {} })
    expect(screen.queryByTestId("terminal-call-open")).toBeNull()
    running.unmount()
    renderCall({ toolName: "terminal-run", status: "completed", input: { terminalId: "t1" }, output: "Finished in 1.5 s." })
    expect(screen.queryByTestId("terminal-call-open")).toBeNull()
  })
})

describe("Teros handles nobody's Claude login [TW-AC-22]", () => {
  const LOGIN_TOOL = ["terminal", "request", "sign", "in"].join("-")
  it("no tool name, the removed login tool included, draws a login card or asks the backend about one", () => {
    for (const toolName of [
      LOGIN_TOOL,
      `mca_teros_terminal_${LOGIN_TOOL}`,
      "terminal-request-control",
      "terminal-create",
      "terminal-wait",
    ]) {
      const { container, unmount } = renderCall({ toolName, status: "completed" })
      expect(container.querySelector('[data-testid^="sign"]')).toBeNull()
      expect(container.textContent).not.toMatch(/sign.?in|\/login/i)
      unmount()
    }
    expect(world.calls).toEqual([])
  })
})
