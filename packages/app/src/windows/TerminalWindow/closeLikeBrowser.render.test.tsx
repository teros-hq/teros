import { act, fireEvent, render, renderHook } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  const t = (key: string, o?: Record<string, string>) =>
    (o?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_m, k: string) => o?.[k] ?? "")
  return { ...actual, useTranslation: () => ({ t }) }
})

const toast = vi.hoisted(() => ({ show: vi.fn(), error: vi.fn() }))
vi.mock("../../components/Toast", () => ({ useToast: () => toast }))

const client = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => client }))

const tiling = vi.hoisted(() => ({
  windows: {} as Record<string, { id: string; type: string; props: Record<string, any> }>,
  focusWindow: vi.fn(),
  openWindow: vi.fn(),
  closeWindow: vi.fn(),
}))
vi.mock("../../store/tilingStore", () => ({ useTilingStore: { getState: () => tiling } }))

import type { TFunction } from "i18next"
import { cancelClose, isBusy, isClosing, UNDO_MS } from "./closeTerminal"
import { SessionsList } from "./SessionsList"
import { terminalClosed } from "./terminalChrome"
import type { TerminalSession } from "./terminalSessions"
import { sessionGroups } from "./terminalWindowModel"
import { useEndSession } from "./useEndSession"

const t = ((key: string, o?: Record<string, string>) =>
  (o?.defaultValue ?? key).replace(
    /\{\{(\w+)\}\}/g,
    (_m, k: string) => o?.[k] ?? "",
  )) as unknown as TFunction

const ME = "u_me"
const session = (extra: Partial<TerminalSession> = {}): TerminalSession => ({
  terminalId: "t1",
  title: "Shell 1",
  kind: "shell",
  command: "bash",
  pinned: true,
  persistent: true,
  createdBy: ME,
  createdAt: "",
  lastActivity: "",
  cols: 80,
  rows: 24,
  agentState: null,
  viewers: 0,
  watchers: [],
  driver: { kind: "none", since: 0 },
  agentControl: false,
  openedBy: "person",
  ...extra,
})

const ui = (node: React.ReactElement) =>
  render(
    <TamaguiProvider config={config} defaultTheme="dark">
      {node}
    </TamaguiProvider>,
  )

beforeEach(() => {
  tiling.windows = {}
  for (const fn of [tiling.focusWindow, tiling.openWindow, tiling.closeWindow]) fn.mockReset()
  toast.show.mockReset()
  toast.error.mockReset()
  client.send.mockReset()
  client.send.mockResolvedValue({ ok: true })
})
afterEach(() => {
  cancelClose("t1")
  vi.useRealTimers()
})

describe("closing a Terminal window", () => {
  it("[TOM-AC-8] closing never ends the session, idle or busy, mine, a colleague's or an agent's: the toast says it keeps running, with no action", () => {
    for (const s of [
      session(),
      session({ command: "npm" }),
      session({ command: "claude", kind: "claude", agentState: { state: "working", at: "" } }),
      session({ createdBy: "u_other" }),
      session({ createdBy: "agent:app_1", openedBy: "agent" }),
    ]) {
      const note = vi.fn()
      terminalClosed(s, t, note)
      expect(note).toHaveBeenCalledTimes(1)
      expect(note).toHaveBeenCalledWith("Shell 1 keeps running")
    }
    expect(client.send).not.toHaveBeenCalled()
    expect(tiling.closeWindow).not.toHaveBeenCalled()
  })

  it("[TOM-AC-5] anything in the foreground, a working agent, an agent typing or an unknown foreground counts as running", () => {
    expect(isBusy(session())).toBe(false)
    expect(isBusy(session({ command: "zsh" }))).toBe(false)
    expect(isBusy(session({ command: "claude", kind: "claude" }))).toBe(true)
    expect(isBusy(session({ command: "npm" }))).toBe(true)
    expect(isBusy(session({ command: null }))).toBe(true)
    expect(isBusy(session({ agentState: { state: "working", at: "" } }))).toBe(true)
    expect(isBusy(session({ driver: { kind: "agent", id: "agent:a", since: 0 } }))).toBe(true)
  })
})

describe("ending a session", () => {
  const end = (target: TerminalSession) => {
    const { result } = renderHook(() => useEndSession("work_a"))
    act(() => result.current(target))
  }

  it("[TOM-AC-8] End session ends on the server with the undo window, closes the window that shows it and says so with Undo", () => {
    tiling.windows = { w1: { id: "w1", type: "terminal", props: { terminalId: "t1" } } }
    end(session())
    expect(client.send).toHaveBeenCalledWith("terminal", "destroy", {
      terminalId: "t1",
      undoMs: UNDO_MS,
    })
    expect(tiling.closeWindow).toHaveBeenCalledWith("w1")
    expect(toast.show).toHaveBeenCalledWith(
      "Shell 1 ended",
      expect.objectContaining({
        duration: UNDO_MS,
        action: expect.objectContaining({ label: "Undo" }),
      }),
    )
    expect(isClosing("t1")).toBe(true)
  })

  it("[TOM-AC-8] Undo cancels the end on the server and brings the session back in a window", async () => {
    end(session())
    client.send.mockResolvedValueOnce({ ok: true, cancelled: true })
    const undo = toast.show.mock.calls[0][1].action.onPress as () => void
    await act(async () => {
      undo()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(client.send).toHaveBeenLastCalledWith("terminal", "cancelClose", { terminalId: "t1" })
    expect(tiling.openWindow).toHaveBeenCalledWith(
      "terminal",
      { workspaceId: "work_a", terminalId: "t1" },
      { inNewTab: true },
    )
    expect(isClosing("t1")).toBe(false)
  })

  it("[TOM-AC-8] an end the server refuses says it could not end the session, and the session is listed again", async () => {
    client.send.mockRejectedValueOnce(new Error("ACCESS_DENIED"))
    const { result } = renderHook(() => useEndSession("work_a"))
    await act(async () => {
      result.current(session())
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(toast.error).toHaveBeenCalledWith("Could not end the session", "ACCESS_DENIED")
    expect(isClosing("t1")).toBe(false)
  })
})

describe("ending from the sessions list", () => {
  const rows = [
    session({ terminalId: "t_idle", title: "Shell 1" }),
    session({ terminalId: "t_busy", title: "Build", command: "npm" }),
    session({
      terminalId: "t_agent",
      title: "Agent",
      createdBy: "agent:app_1",
      openedBy: "agent",
    }),
  ]

  it("[TOM-AC-5] with nothing said, the list offers the end control on every session: mine, a colleague's and an agent's", () => {
    const all = [
      ...rows,
      session({ terminalId: "t_theirs", title: "Theirs", createdBy: "u_other" }),
    ]
    const { queryByTestId } = ui(
      <SessionsList
        groups={sessionGroups(all, new Set())}
        currentId={null}
        me={ME}
        role="write"
        onPick={() => {}}
        onNew={() => {}}
        onEnd={() => {}}
        onClose={() => {}}
      />,
    )
    for (const id of ["t_idle", "t_busy", "t_agent", "t_theirs"])
      expect(queryByTestId(`terminal-sessions-row-${id}-end`)).toBeTruthy()
  })
  it("[TOM-AC-20] the end control is a trash icon labelled with the session to end, not an X", () => {
    const { getByTestId } = ui(
      <SessionsList
        groups={sessionGroups([session({ terminalId: "t_idle", title: "Shell 1" })], new Set())}
        currentId={null}
        me={ME}
        role="write"
        onPick={() => {}}
        onNew={() => {}}
        onEnd={() => {}}
        onClose={() => {}}
      />,
    )
    const end = getByTestId("terminal-sessions-row-t_idle-end")
    expect(end.querySelector(".ph-trash")).not.toBeNull()
    expect(end.querySelector(".ph-x")).toBeNull()
    expect(end.getAttribute("aria-label")).toBe("End Shell 1")
  })
  const list = (extra: Record<string, unknown> = {}) =>
    ui(
      <SessionsList
        groups={sessionGroups(rows, new Set())}
        currentId={null}
        me={ME}
        onPick={() => {}}
        onNew={() => {}}
        onClose={() => {}}
        {...extra}
      />,
    )

  it("[TOM-AC-5] each row I may end has an end control that ends it without picking the row; rows I may not end have none", () => {
    const onEnd = vi.fn()
    const onPick = vi.fn()
    const { getByTestId, queryByTestId } = list({
      onEnd,
      onPick,
      mayEnd: (s: TerminalSession) => s.terminalId !== "t_agent",
    })
    expect(queryByTestId("terminal-sessions-row-t_agent-end")).toBeNull()
    const control = getByTestId("terminal-sessions-row-t_idle-end")
    expect(control.getAttribute("aria-label")).toBe("End Shell 1")
    fireEvent.click(control)
    expect(onEnd).toHaveBeenCalledWith(rows[0])
    expect(onPick).not.toHaveBeenCalled()
  })

  it("[FLOAT-AC-16] a row keeps its status mark beside the end control", () => {
    const working = session({
      terminalId: "t_work",
      title: "Claude",
      command: "claude",
      agentState: { state: "working", at: "2026-11-10T10:05:00.000Z" },
    })
    const { getByTestId } = ui(
      <SessionsList
        groups={sessionGroups([working], new Set())}
        currentId={null}
        me={ME}
        onPick={() => {}}
        onNew={() => {}}
        onEnd={() => {}}
        onClose={() => {}}
      />,
    )
    expect(
      getByTestId("terminal-sessions-row-t_work").querySelector('[data-testid^="window-status-"]'),
    ).toBeTruthy()
    expect(getByTestId("terminal-sessions-row-t_work-end")).toBeTruthy()
  })

  it("[TOM-AC-5] without a way to end, no row offers it", () => {
    const { queryByTestId } = list()
    expect(queryByTestId("terminal-sessions-row-t_idle-end")).toBeNull()
  })

  it("[TOM-AC-5] a session with something running takes a second click: the control first turns into End", () => {
    const onEnd = vi.fn()
    const { getByTestId } = list({ onEnd })
    fireEvent.click(getByTestId("terminal-sessions-row-t_busy-end"))
    expect(onEnd).not.toHaveBeenCalled()
    const armed = getByTestId("terminal-sessions-row-t_busy-end")
    expect(armed.textContent).toBe("End")
    expect(armed.getAttribute("aria-label")).toBe("Click again to end the session")
    fireEvent.click(armed)
    expect(onEnd).toHaveBeenCalledWith(rows[1])
  })

  it("[TOM-AC-8] a session that is ending leaves the list at once and comes back if the end is undone", () => {
    const { result } = renderHook(() => useEndSession("work_a"))
    const { queryByTestId } = list({ onEnd: () => {} })
    act(() => result.current(rows[0]))
    expect(queryByTestId("terminal-sessions-row-t_idle")).toBeNull()
    act(() => {
      cancelClose("t_idle")
    })
    expect(queryByTestId("terminal-sessions-row-t_idle")).toBeTruthy()
  })
})
