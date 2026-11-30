import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { fireEvent, render, renderHook, waitFor } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, o?: Record<string, string>) =>
        (o?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_m, k: string) => o?.[k] ?? ""),
    }),
  }
})

const tiling = vi.hoisted(() => ({
  windows: {} as Record<string, { id: string; type: string; props: Record<string, any> }>,
  focusWindow: vi.fn(),
  openWindow: vi.fn(),
  updateWindowProps: vi.fn(),
  closeWindow: vi.fn(),
}))
vi.mock("../../store/tilingStore", () => ({ useTilingStore: { getState: () => tiling } }))
const server = vi.hoisted(() => ({
  send: vi.fn(
    async (_domain: string, _action: string, _payload: unknown): Promise<unknown> => null,
  ),
}))
vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => server }))

import en from "../../i18n/locales/en-US.json"
import es from "../../i18n/locales/es-ES.json"
import { terminalWindowDefinition } from "./definition"
import { TerminalPicker } from "./TerminalPicker"
import type { TerminalSession } from "./terminalSessions"
import { createPayloadOf, opensOnPicker, sessionGroups } from "./terminalWindowModel"
import { useTerminalMachine } from "./useTerminalMachine"

const ME = "u_me"
const SPACE_WORDS = /personal|shared|watch|view only/i
const session = (extra: Partial<TerminalSession>): TerminalSession => ({
  terminalId: "t1",
  title: "Shell 1",
  kind: "shell",
  command: "bash",
  pinned: true,
  persistent: true,
  createdBy: ME,
  createdAt: "2026-11-13T10:00:00.000Z",
  lastActivity: "2026-11-13T10:00:00.000Z",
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
const here = dirname(fileURLToPath(import.meta.url))
const appSrc = join(here, "..", "..")

beforeEach(() => {
  tiling.windows = {}
  tiling.updateWindowProps.mockClear()
  tiling.closeWindow.mockClear()
  server.send.mockReset()
})

describe("the window asks the workspace's machine", () => {
  it("[TOM-AC-3] the Terminal asks terminal.machine for the workspace's Bash app and uses it", async () => {
    server.send.mockResolvedValueOnce({
      workspaceId: "work_a",
      machine: { appId: "app_bash_iria", mcaId: "mca.teros.bash", status: "running" },
    })
    const { result } = renderHook(() => useTerminalMachine("work_a"))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(server.send).toHaveBeenCalledWith("terminal", "machine", { workspaceId: "work_a" })
    expect(result.current).toMatchObject({
      appId: "app_bash_iria",
      mcaId: "mca.teros.bash",
      status: "running",
    })
  })

  it("[TOM-AC-3] a workspace without a Bash app has no machine: no app to open a terminal on", async () => {
    server.send.mockResolvedValueOnce({ workspaceId: "work_a", machine: null })
    const { result } = renderHook(() => useTerminalMachine("work_a"))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current).toMatchObject({ appId: null, mcaId: null, status: null })
  })

  it("[TOM-AC-3] a refusal leaves no app, and nothing is asked without a workspace", async () => {
    server.send.mockRejectedValueOnce(
      Object.assign(new Error("no"), { code: "FORBIDDEN_WORKSPACE_ROLE" }),
    )
    const refused = renderHook(() => useTerminalMachine("work_a"))
    await waitFor(() => expect(refused.result.current.loading).toBe(false))
    expect(refused.result.current.appId).toBeNull()
    server.send.mockClear()
    const none = renderHook(() => useTerminalMachine(undefined))
    await waitFor(() => expect(none.result.current.loading).toBe(false))
    expect(server.send).not.toHaveBeenCalled()
  })

  it("[TOM-AC-4] a create sends no space: the workspace's machine app, the session id and its shape", () => {
    const payload = createPayloadOf({
      terminalId: "t9",
      appId: "app_bash",
      mcaId: "mca.teros.bash",
      sessions: [],
      cwd: "/workspace",
    })
    expect(payload).toMatchObject({
      terminalId: "t9",
      appId: "app_bash",
      mcaId: "mca.teros.bash",
      cwd: "/workspace",
      subscribe: false,
    })
    expect(payload).not.toHaveProperty("space")
    expect(payload).not.toHaveProperty("preset")
  })
})

describe("no spaces in the Terminal window", () => {
  it("[TOM-AC-7] a layout saved with a space still opens: the space is dropped and an empty window opens on the start page", () => {
    expect(
      terminalWindowDefinition.deserialize?.({
        workspaceId: "work_a",
        terminalId: "t1",
        space: "shared",
      }),
    ).toEqual({ workspaceId: "work_a", terminalId: "t1" })
    expect(opensOnPicker({ space: "shared" })).toBe(true)
    expect(opensOnPicker({ space: "personal", terminalId: "t1" })).toBe(false)
  })

  it("[TOM-AC-7] the start page offers one New terminal row, highlighted, then the sessions, with no space words", () => {
    const groups = sessionGroups(
      [
        session({ terminalId: "t_mine" }),
        session({ terminalId: "t_theirs", createdBy: "u_quinn" }),
        session({ terminalId: "t_agent", createdBy: "agent:app_1", openedBy: "agent" }),
      ],
      new Set(),
    )
    const { getByTestId, queryByTestId } = ui(
      <TerminalPicker
        windowId="w1"
        workspaceId="work_a"
        groups={groups}
        me={ME}
        onEnd={() => {}}
      />,
    )
    const start = getByTestId("terminal-start")
    expect(start.textContent).not.toMatch(SPACE_WORDS)
    expect(getByTestId("terminal-sessions-new").getAttribute("aria-selected")).toBe("true")
    expect(getByTestId("terminal-sessions-new").textContent).toContain("New terminal")
    expect(queryByTestId("terminal-sessions-new-shared")).toBeNull()
    fireEvent.keyDown(getByTestId("terminal-sessions-search"), { key: "Enter" })
    const [, props] = tiling.updateWindowProps.mock.calls.at(-1) ?? []
    expect(props).toMatchObject({ workspaceId: "work_a", pendingCreate: true })
    expect(props).not.toHaveProperty("space")
  })

  it("[TOM-AC-7] nothing in the app asks the shared library for a terminal's space, and the space components are gone", () => {
    expect(existsSync(join(appSrc, "components", "sharing"))).toBe(false)
    expect(existsSync(join(here, "TerminalSpaceCard.tsx"))).toBe(false)
    const files = readdirSync(appSrc, { recursive: true })
      .map(String)
      .filter((f) => /\.tsx?$/.test(f) && !f.includes("node_modules") && !/\.test\./.test(f))
    const offenders = files.filter((f) =>
      /terminalSessionSpace|\bisSpace\b|type Space\b|SpaceChip|SharedSpaceNotice/.test(
        readFileSync(join(appSrc, f), "utf8"),
      ),
    )
    expect(offenders).toEqual([])
  })

  it("[TOM-AC-7] the window's words, in both languages, speak of no space", () => {
    for (const locale of [en, es] as Array<Record<string, any>>) {
      expect(locale.sharing).toBeUndefined()
      const words = JSON.stringify([locale.terminal.window, locale.terminal.controlRequest])
      expect(words).not.toMatch(/personal|shared|compartid|watch|view only|solo lectura|mirar/i)
    }
  })
})

describe("closing a Terminal window", () => {
  it("[TOM-AC-8] the window publishes no close guard: nothing is asked before it closes", () => {
    const content = readFileSync(join(here, "TerminalWindowContent.tsx"), "utf8")
    expect(content).not.toMatch(/closeGuard/)
    expect(content).toMatch(/onClose: \(\) => terminalClosed\(/)
  })
})

describe("a new terminal is always an empty shell (TOM-REQ-28)", () => {
  it("[TOM-AC-28] no locale offers a Claude Code terminal", () => {
    for (const locale of ["en-US", "es-ES", "ko-KR"]) {
      const text = readFileSync(join(here, "..", "..", "i18n", "locales", `${locale}.json`), "utf8")
      expect(text, locale).not.toMatch(/"newClaude"/)
    }
  })
})

describe("the Terminal window names no program (TOM-REQ-26)", () => {
  it("[TOM-AC-26] no window code names a program: no sparkle, no agent names, no Claude preset", () => {
    const names = /\b(claude|codex|opencode|aider|gemini)\b|"pi"|sparkle/i
    const files = readdirSync(here).filter(
      (f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) && f !== "terminalBundle.ts",
    )
    for (const file of files) {
      const code = readFileSync(join(here, file), "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
        .join("\n")
      expect(code.match(names), file).toBeNull()
    }
  })
})
