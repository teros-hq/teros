import { render } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { TerminalSession } from "../../windows/TerminalWindow/terminalSessions"

const seen = vi.hoisted(() => ({ tools: [] as unknown[], contexts: [] as unknown[] }))

vi.mock("./screenQuestion", () => ({
  useScreenQuestion: () => ({ question: "Proceed?", detail: null, options: [{ key: "1", label: "Yes", selected: true }] }),
  fallbackQuestion: () => ({ question: null, detail: null, options: [] }),
}))
vi.mock("../chat/bubbles/ToolCallBlock", async () => {
  const { useContext } = await import("react")
  const { TerminalOpenContext } = await import("../mca/renderers/terminal/TerminalRenderer")
  return {
    ToolCallBlock: ({ tool }: { tool: unknown }) => {
      seen.tools.push(tool)
      seen.contexts.push(useContext(TerminalOpenContext))
      return null
    },
  }
})
vi.mock("../mca/renderers/terminal/TerminalRenderer", async () => {
  const { createContext } = await import("react")
  return { TerminalOpenContext: createContext(null) }
})

import { TerminalNeedRow } from "./TerminalNeedRow"

const session: TerminalSession = {
  terminalId: "t1",
  ownerWorkspaceId: "w2",
  title: "Build",
  kind: "claude",
  command: "claude",
  pinned: true,
  persistent: true,
  createdBy: "u_me",
  createdAt: "2026-11-10T10:00:00.000Z",
  lastActivity: "2026-11-10T10:00:00.000Z",
  cols: 80,
  rows: 24,
  agentState: { state: "blocked", at: "x" },
  viewers: 0,
  watchers: [],
}

describe("a terminal notice in the inbox", () => {
  it("[TOM-AC-19] is the tool row permission requests use, opening in its own workspace and closing the notices", () => {
    const onOpen = vi.fn()
    render(<TerminalNeedRow need={{ workspaceId: "w2", workspaceName: "Acme", kind: "blocked", session }} onOpen={onOpen} />)
    expect(seen.tools[0]).toMatchObject({
      toolName: "terminal-wait",
      mcaId: "mca.teros.terminal",
      status: "completed",
      input: { terminalId: "t1" },
    })
    expect((seen.tools[0] as { output: string }).output).toContain("1. Yes")
    expect(seen.contexts[0]).toEqual({ workspaceId: "w2", onOpen })
  })
})
