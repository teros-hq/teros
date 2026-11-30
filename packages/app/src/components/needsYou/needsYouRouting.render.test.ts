import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { isBlockedOn } from "../../windows/TerminalWindow/sessionStatus"
import type { TerminalSession } from "../../windows/TerminalWindow/terminalSessions"
import { parseTerminalQuestion } from "../mca/renderers/terminal/needsYou"
import { selectTerminalNeeds } from "./terminalNeeds"

const screens = JSON.parse(
  readFileSync(resolve(process.cwd(), "../backend/tests/fixtures/needs-you-screens.json"), "utf8"),
) as Array<{ n: number; lines: string[] }>
const screen = (n: number) => screens[n - 1].lines.join("\n")

const ME = "u_me"
const BLOCKED_AT = "2026-11-16T19:36:03.000Z"
const at = (minutes: number) => Date.parse(BLOCKED_AT) + minutes * 60_000
const AGENT = { kind: "agent" as const, id: "agent:ada", name: "Ada", since: 0 }

const session = (extra: Partial<TerminalSession> = {}): TerminalSession => ({
  terminalId: "t1",
  ownerWorkspaceId: "w1",
  title: "Shell 1",
  kind: "shell",
  command: "claude",
  pinned: true,
  persistent: true,
  createdBy: ME,
  createdAt: "2026-11-16T19:00:00.000Z",
  lastActivity: "2026-11-16T19:36:03.000Z",
  cols: 120,
  rows: 40,
  agentState: { state: "blocked", message: "Do you want to proceed?", at: BLOCKED_AT },
  viewers: 0,
  watchers: [],
  driver: { kind: "none", since: 0 },
  agentControl: true,
  ...extra,
})

const ws = [{ workspaceId: "w1", name: "W1", role: "owner" as const }]

describe("the question shown is the dialog's, replayed on the 2026-11-16 Claude Code session", () => {
  it("[TOM-AC-31] the trust dialog shows its two options, not the numbered lines the agent typed", () => {
    const q = parseTerminalQuestion(screen(34), "(selected: No, exit)")
    expect(q.options.map((o) => o.label)).toEqual(["No, exit", "Yes, I trust this folder"])
    expect(q.options[0].selected).toBe(true)
  })

  it("[TOM-AC-31] the AskUserQuestion menu shows 1-4, with the option under its rule", () => {
    const q = parseTerminalQuestion(screen(23))
    expect(q.options.map((o) => o.key)).toEqual(["1", "2", "3", "4"])
    expect(q.options[3].label).toBe("Chat about this")
  })

  it("[TOM-AC-31] the permission prompt keeps its four options", () => {
    const q = parseTerminalQuestion(screen(21))
    expect(q.question).toBe("Do you want to proceed?")
    expect(q.options.map((o) => o.key)).toEqual(["1", "2", "3", "4"])
  })
})

describe("a blocked session is the driving agent's to answer first", () => {
  const WAITING = [{ id: "agent:ada", kind: "agent" as const, name: "Ada" }]

  it("[TOM-AC-31] an agent waiting on the session answers it, until the block has lasted 5 minutes", () => {
    const driven = session({ driver: AGENT, watchers: WAITING })
    expect(isBlockedOn(driven, ME, "owner", at(1))).toBe(false)
    expect(isBlockedOn(driven, ME, "owner", at(4.9))).toBe(false)
    expect(isBlockedOn(driven, ME, "owner", at(5))).toBe(true)
    expect(selectTerminalNeeds({ w1: [driven] }, ws, ME, at(1))).toEqual([])
    expect(selectTerminalNeeds({ w1: [driven] }, ws, ME, at(6)).map((n) => n.kind)).toEqual(["blocked"])
  })

  it("[TOM-AC-31] an agent that left the session a minute ago (turn over, died, the runner) leaves it to the person", () => {
    const answering = session({ driver: AGENT, agentSeenAt: at(0.5) })
    expect(isBlockedOn(answering, ME, "owner", at(1))).toBe(false)
    expect(isBlockedOn(answering, ME, "owner", at(1.5))).toBe(true)
    expect(isBlockedOn(session({ driver: AGENT }), ME, "owner", at(0))).toBe(true)
  })

  it("[TOM-AC-31] a runner's question reaches the person at once: its keys and its watch do not answer", () => {
    const runner = session({ driver: AGENT, lastInput: { kind: "agent", id: "agent:ada", at: at(0) } })
    expect(isBlockedOn(runner, ME, "owner", at(0.1))).toBe(true)
    expect(selectTerminalNeeds({ w1: [runner] }, ws, ME, at(0.1)).map((n) => n.kind)).toEqual(["blocked"])
  })

  it("[TOM-AC-31] the 5 minutes count from when the block started, and a block with no valid time reaches the person", () => {
    const moved = session({
      driver: AGENT,
      watchers: WAITING,
      agentState: { state: "blocked", message: "Pick (selected: 2. B)", at: new Date(at(5.5)).toISOString(), since: BLOCKED_AT },
    })
    expect(isBlockedOn(moved, ME, "owner", at(6))).toBe(true)
    const timeless = session({ driver: AGENT, watchers: WAITING, agentState: { state: "blocked", at: "" } })
    expect(isBlockedOn(timeless, ME, "owner", at(0))).toBe(true)
  })

  it("[TOM-AC-31] with nobody or a person at the wheel, the person is asked at once", () => {
    expect(isBlockedOn(session(), ME, "owner", at(0))).toBe(true)
    const person = session({ driver: { kind: "human", id: ME, since: 0 } })
    expect(isBlockedOn(person, ME, "owner", at(0))).toBe(true)
    expect(selectTerminalNeeds({ w1: [session()] }, ws, ME, at(0)).map((n) => n.kind)).toEqual(["blocked"])
  })

  it("[TOM-AC-31] an agent's explicit hand-over reaches the person at once, even while it drives", () => {
    const handOver = { kind: "outside" as const, prompt: "copy the code", links: ["https://github.com/login/device"], codes: ["AB12-CD34"], at: at(0) }
    const driven = session({ driver: AGENT, watchers: WAITING, agentState: null, handOver })
    expect(selectTerminalNeeds({ w1: [driven] }, ws, ME, at(0)).map((n) => n.kind)).toEqual(["handover"])
  })
})
