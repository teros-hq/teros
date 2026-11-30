/**
 * Unit tests — Claude Code runner, the pure parts
 * (docs/specs/tasks/20261031_claude-code-runner.md).
 *
 * No database: the launch options (CCR-REQ-3), the launch-option validation
 * `terminal.create` applies to bridge calls (CCR-REQ-2), the kick-offs with
 * MCP tool names (CCR-REQ-2, CCR-REQ-7) and the bridge context.
 */
import { describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
// The capability registry first (todo.ts on its own hits the registry's circular import).
import "../../src/mca-actions"
import type { TodoNode } from "../../src/mca-actions/todo"
import {
  ClaudeCodeRunner,
  agentSessionFromStatus,
  bridgeContext,
  buildReviewKickoff,
  describeOutput,
  effectiveKickoff,
  isTerminalGone,
  shouldFallbackToFresh,
  ENV_MCP_CONFIG,
  ENV_SYSTEM_PROMPT,
  ENV_TASK_ID,
  MCP_SERVER_NAME,
  readyVerdict,
  REMINDER_MESSAGE,
  resumeLaunch,
  RUNNER_CWD,
  runnerLaunch,
  runnerStatusOf,
  runnerSystemPrompt,
  TOOL_PREFIX,
  WATCH_MAX_MS,
  WATCH_RETRY_MS,
} from "../../src/services/terminal/claude-code-runner"
import {
  AGENT_STATE_SCRIPT,
  claudeLaunchCommand,
  claudeSetupScript,
  claudeWakeLine,
} from "../../src/services/terminal/claude-code-setup"
import { appendLaunchArgs, parseLaunchOptions } from "../../src/services/terminal/launch-options"
import { buildTodoInitialMessage } from "../../src/services/todo-autoplay-service"

const TOKEN = "tak_0123456789abcdef0123456789abcdef0123456789abcdef"

function task(overrides: Partial<TodoNode> = {}): TodoNode {
  return {
    nodeId: "tn_task1",
    parentId: null,
    workspaceId: "ws_1",
    text: "Ship the thing",
    description: "Make it ship.",
    instructions: "- [ ] build\n- [ ] test",
    completed: false,
    collapsed: false,
    position: 0,
    log: [],
    createdAt: 1,
    updatedAt: 1,
    kind: "task",
    state: "working",
    ...overrides,
  }
}

describe("runnerLaunch (CCR-REQ-3)", () => {
  const launch = runnerLaunch({
    mcpUrl: "http://host.docker.internal:3000/mcp/tasks",
    token: TOKEN,
    nodeId: "tn_task1",
    systemPrompt: "contract",
  })

  it("[CCR-AC-5] carries the token in the environment, never in the arguments", () => {
    const config = JSON.parse(launch.env[ENV_MCP_CONFIG])
    expect(config.mcpServers[MCP_SERVER_NAME]).toEqual({
      type: "http",
      url: "http://host.docker.internal:3000/mcp/tasks",
      headers: { Authorization: `Bearer ${TOKEN}` },
    })
    expect(launch.env[ENV_SYSTEM_PROMPT]).toBe("contract")
    expect(launch.env[ENV_TASK_ID]).toBe("tn_task1")
    expect(launch.args.join(" ")).not.toContain(TOKEN)
    expect(launch.args.join(" ")).toContain(`--mcp-config "$${ENV_MCP_CONFIG}"`)
    expect(launch.args.join(" ")).toContain("--strict-mcp-config")
    expect(launch.args.join(" ")).toContain("--permission-mode auto")
  })

  it("[CCR-AC-5] is exactly what terminal.create accepts from a bridge call", () => {
    const parsed = parseLaunchOptions(launch)
    expect(parsed).toEqual(launch)
    expect(appendLaunchArgs("clear; claude", parsed!.args)).toBe(
      `clear; claude --mcp-config "$${ENV_MCP_CONFIG}" --strict-mcp-config --append-system-prompt "$${ENV_SYSTEM_PROMPT}" --permission-mode auto`,
    )
  })
})

describe("parseLaunchOptions (CCR-REQ-2)", () => {
  it("absent → null; empty object → no env, no args", () => {
    expect(parseLaunchOptions(undefined)).toBeNull()
    expect(parseLaunchOptions(null)).toBeNull()
    expect(parseLaunchOptions({})).toEqual({ env: {}, args: [] })
  })

  it("rejects non-TEROS environment, non-string values and shell fragments in args", () => {
    expect(() => parseLaunchOptions({ env: { ANTHROPIC_API_KEY: "x" } })).toThrow(/TEROS_/)
    expect(() => parseLaunchOptions({ env: { HOME: "/tmp" } })).toThrow(/TEROS_/)
    expect(() => parseLaunchOptions({ env: { TEROS_X: 1 } })).toThrow(/string/)
    expect(() => parseLaunchOptions({ args: ["--ok", "; rm -rf /"] })).toThrow(
      /not an allowed argument/,
    )
    expect(() => parseLaunchOptions({ args: ["$(whoami)"] })).toThrow(/not an allowed argument/)
    expect(() => parseLaunchOptions({ args: ['"$HOME"'] })).toThrow(/not an allowed argument/)
    expect(() => parseLaunchOptions({ args: "x" })).toThrow(/array/)
    expect(() => parseLaunchOptions([])).toThrow(/object/)
  })

  it("accepts long flags, bare words and quoted TEROS_* references", () => {
    expect(
      parseLaunchOptions({ args: ["--permission-mode", "acceptEdits", '"$TEROS_A"'] }),
    ).toEqual({
      env: {},
      args: ["--permission-mode", "acceptEdits", '"$TEROS_A"'],
    })
  })
})

describe("kick-offs with MCP tool names (CCR-REQ-2, CCR-REQ-7)", () => {
  it("the task kick-off names the tools with the MCP prefix", () => {
    const msg = buildTodoInitialMessage(task(), { path: ["Product"], toolPrefix: TOOL_PREFIX })
    expect(msg).toContain(`${TOOL_PREFIX}set-output`)
    expect(msg).toContain(`${TOOL_PREFIX}set-state`)
    expect(msg).toContain(`${TOOL_PREFIX}get-node`)
    expect(msg).not.toContain("todo-list_")
    expect(msg).toContain("**Path:** Product")
  })

  it("without a prefix the kick-off keeps the todo-list names (TODOAP unchanged)", () => {
    const msg = buildTodoInitialMessage(task(), { path: [] })
    expect(msg).toContain("todo-list_set-output")
    expect(msg).not.toContain(TOOL_PREFIX)
  })

  it("[CCR-AC-7] the review kick-off carries the delivered output, the log and the three outcomes", () => {
    const node = task({
      state: "review",
      output: { format: "markdown", markdown: "# Report\nAll good." },
      log: [
        {
          timestamp: 1_700_000_000_000,
          text: "Autoplay: started by Claude Code",
          actor: { kind: "system" },
        },
      ],
    })
    const msg = buildReviewKickoff(node, { path: [], toolPrefix: TOOL_PREFIX, notes: node.log })
    expect(msg).toContain("# Report\nAll good.")
    expect(msg).toContain("tn_task1")
    expect(msg).toContain("Autoplay: started by Claude Code")
    expect(msg).toContain(`${TOOL_PREFIX}set-state\` with state \`done\``)
    expect(msg).toContain(`state \`working\` and a \`reply\``)
    expect(msg).toContain(`${TOOL_PREFIX}add-log-entry`)
  })

  it("describeOutput renders every output format", () => {
    expect(describeOutput(null)).toMatch(/No output/)
    expect(describeOutput({ format: "markdown", markdown: "md" })).toBe("md")
    expect(describeOutput({ format: "form", fields: [], values: { a: 1 } })).toContain('"a": 1')
    expect(
      describeOutput({
        format: "file",
        objectId: "o",
        url: "https://x/y.pdf",
        name: "y.pdf",
        mime: "application/pdf",
        size: 12,
      }),
    ).toContain("y.pdf")
  })

  it("the contract names the task and the MCP server for both kinds", () => {
    expect(runnerSystemPrompt("task", "tn_1")).toContain("tn_1")
    expect(runnerSystemPrompt("task", "tn_1")).toContain(TOOL_PREFIX)
    expect(runnerSystemPrompt("task", "tn_1")).toContain('"review"')
    expect(runnerSystemPrompt("review", "tn_1")).toContain('"done"')
    expect(REMINDER_MESSAGE).toContain(`${TOOL_PREFIX}set-output`)
  })
})

describe("bridgeContext", () => {
  it("acts as the billing user through the bash app with the agent as actor", () => {
    expect(bridgeContext("app_bash", "ws_1", "ag_runner", "u_owner")).toEqual({
      userId: "u_owner",
      sessionId: "mca:app_bash",
      ip: "claude-code-runner",
      actor: { kind: "agent", agentId: "ag_runner", workspaceId: "ws_1", appId: "app_bash" },
    })
  })
})

describe("resumeLaunch (CCR-REQ-8)", () => {
  it("[CCR-AC-2] is runnerLaunch plus --resume <sessionId>, same environment", () => {
    const fresh = runnerLaunch({
      mcpUrl: "http://host.docker.internal:3000/mcp/tasks",
      token: TOKEN,
      nodeId: "tn_task1",
      systemPrompt: "contract",
    })
    const resumed = resumeLaunch({
      mcpUrl: "http://host.docker.internal:3000/mcp/tasks",
      token: TOKEN,
      nodeId: "tn_task1",
      systemPrompt: "contract",
      sessionId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    })
    expect(resumed.env).toEqual(fresh.env)
    expect(resumed.cwd).toEqual(fresh.cwd)
    expect(resumed.args.slice(0, fresh.args.length)).toEqual(fresh.args)
    expect(resumed.args.slice(fresh.args.length)).toEqual([
      "--resume",
      "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    ])
    // still a valid terminal.create payload
    expect(parseLaunchOptions(resumed)).toEqual(resumed)
  })

  it("[CCR-AC-2] rejects a malformed session id — never interpolates it into a command line", () => {
    expect(() =>
      resumeLaunch({
        mcpUrl: "http://host.docker.internal:3000/mcp/tasks",
        token: TOKEN,
        nodeId: "tn_task1",
        systemPrompt: "contract",
        sessionId: "rm -rf /; echo",
      }),
    ).toThrow()
    expect(() =>
      resumeLaunch({
        mcpUrl: "http://host.docker.internal:3000/mcp/tasks",
        token: TOKEN,
        nodeId: "tn_task1",
        systemPrompt: "contract",
        sessionId: "",
      }),
    ).toThrow()
  })
})

describe("runnerStatusOf (CCR-REQ-8)", () => {
  it("reads the stored status, absent reads as live, no record as gone (nothing to resume)", () => {
    const now = Date.now()
    expect(runnerStatusOf({ kind: "claude-code", terminalId: "t1", startedAt: 1, lastAliveAt: now, status: "sleeping" })).toBe("sleeping")
    expect(runnerStatusOf({ kind: "claude-code", terminalId: "t1", startedAt: 1, lastAliveAt: now, status: "gone" })).toBe("gone")
    expect(runnerStatusOf({ kind: "claude-code", terminalId: "t1", startedAt: now })).toBe("live")
    expect(runnerStatusOf(null)).toBe("gone")
  })

  it("a live/sleeping record older than WATCH_MAX_MS reads as gone (the watch is dead)", () => {
    const stale = Date.now() - (WATCH_MAX_MS + 60_000)
    expect(
      runnerStatusOf({ kind: "claude-code", terminalId: "t1", startedAt: 1, lastAliveAt: stale, status: "live" }),
    ).toBe("gone")
    expect(
      runnerStatusOf({ kind: "claude-code", terminalId: "t1", startedAt: 1, lastAliveAt: stale, status: "sleeping" }),
    ).toBe("gone")
    // a fresh pulse still reads as itself
    expect(
      runnerStatusOf({ kind: "claude-code", terminalId: "t1", startedAt: 1, lastAliveAt: Date.now(), status: "live" }),
    ).toBe("live")
    // gone stays gone regardless of age
    expect(
      runnerStatusOf({ kind: "claude-code", terminalId: "t1", startedAt: 1, lastAliveAt: stale, status: "gone" }),
    ).toBe("gone")
  })
})

describe("readyVerdict (CCR-REQ-8)", () => {
  const base = {
    question: null,
    alive: true,
    command: "claude",
    agentState: null,
    screen: { lines: ["❯ "] },
  }
  const signIn = { lines: ["Select login method:", "", " ❯ 1. Claude account with subscription", "   2. Anthropic Console account"] }

  it("[TOM-AC-26] the runner, not the terminal, knows Claude Code's sign-in screen: shown on the ready screen, the open fails", () => {
    const shown = readyVerdict({ ...base, met: true, reason: "blocked", screen: signIn })
    expect(shown.ok).toBe(false)
    expect(shown.error).toContain("sign-in")
  })

  it("ready is ready, no kick-off skip", () => {
    expect(readyVerdict({ ...base, met: true, reason: "ready" })).toEqual({
      ok: true,
      personDrove: false,
      error: null,
    })
  })

  it("a person taking the wheel mid-open is success, not a failure", () => {
    expect(readyVerdict({ ...base, met: false, reason: "driver" })).toEqual({
      ok: true,
      personDrove: true,
      error: null,
    })
  })


  it("a sign-in screen, ended and timeout still fail the open", () => {
    const auth = readyVerdict({ ...base, met: false, reason: "timeout", screen: signIn })
    expect(auth.ok).toBe(false)
    expect(auth.error).toContain("sign-in")
    const ended = readyVerdict({ ...base, met: false, reason: "ended" })
    expect(ended.ok).toBe(false)
    expect(ended.error).toContain("did not become ready")
    const timeout = readyVerdict({ ...base, met: false, reason: "timeout", message: "30s" })
    expect(timeout.ok).toBe(false)
    expect(timeout.error).toContain("timeout: 30s")
  })
})

describe("agentSessionFromStatus (terminal.status → session id)", () => {
  const id = "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
  it("reads status.agentSession from the handler's { status } envelope", () => {
    expect(agentSessionFromStatus({ status: { agentSession: id }, woke: "sleeping" })).toBe(id)
  })
  it("tolerates a flat shape and trims", () => {
    expect(agentSessionFromStatus({ agentSession: ` ${id}\n` })).toBe(id)
  })
  it("returns null for a fresh pane (empty/null/missing) without throwing", () => {
    expect(agentSessionFromStatus({ status: { agentSession: "" } })).toBeNull()
    expect(agentSessionFromStatus({ status: { agentSession: null } })).toBeNull()
    expect(agentSessionFromStatus({ status: {} })).toBeNull()
    expect(agentSessionFromStatus(undefined)).toBeNull()
  })
  it("rejects ids that are not safe to put on a command line", () => {
    expect(agentSessionFromStatus({ status: { agentSession: "rm -rf /; echo" } })).toBeNull()
  })
})

describe("single-flight open (CCR-REQ-2)", () => {
  // The race: runner.terminalId is written only after the ready wait, so a
  // second start for the same task (autoplay retry, manual start-node after a
  // client timeout) used to open another terminal.
  function harness() {
    const runner = new ClaudeCodeRunner({} as never)
    const calls: string[] = []
    const gates: Array<{ resolve: () => void; reject: (e: Error) => void }> = []
    ;(runner as unknown as { openOnce: (...a: unknown[]) => Promise<TodoNode> }).openOnce = (
      _kind,
      _ws,
      node,
    ) => {
      calls.push((node as TodoNode).nodeId)
      return new Promise<TodoNode>((resolve, reject) => {
        gates.push({ resolve: () => resolve(node as TodoNode), reject })
      })
    }
    return { runner, calls, gates }
  }

  it("[CCR-AC-1] a start while another for the same task is booting joins it", async () => {
    const { runner, calls, gates } = harness()
    const a = runner.startTask("ws_1", task(), "ag_1", "u_1")
    await new Promise((r) => setTimeout(r, 5)) // the scheduler's retry, mid-boot
    const b = runner.startTask("ws_1", task(), "ag_1", "u_1")
    expect(calls).toEqual(["tn_task1"])
    gates[0].resolve()
    const [ra, rb] = await Promise.all([a, b])
    expect(rb).toBe(ra)
  })

  it("[CCR-AC-1] different tasks do not block each other", async () => {
    const { runner, calls } = harness()
    void runner.startTask("ws_1", task(), "ag_1", "u_1")
    void runner.startTask("ws_1", task({ nodeId: "tn_task2" }), "ag_1", "u_1")
    expect(calls).toEqual(["tn_task1", "tn_task2"])
  })

  it("[CCR-AC-1] after a failed boot the next start opens again", async () => {
    const { runner, calls, gates } = harness()
    const a = runner.startTask("ws_1", task(), "ag_1", "u_1")
    gates[0].reject(new Error("ready timeout"))
    await expect(a).rejects.toThrow("ready timeout")
    void runner.startTask("ws_1", task(), "ag_1", "u_1")
    expect(calls).toHaveLength(2)
  })

  it("[CCR-AC-1] after a completed boot the next start opens again (it reuses the live terminal)", async () => {
    const { runner, calls, gates } = harness()
    const a = runner.startTask("ws_1", task(), "ag_1", "u_1")
    gates[0].resolve()
    await a
    void runner.startTask("ws_1", task(), "ag_1", "u_1")
    expect(calls).toHaveLength(2)
  })
})

describe("effectiveKickoff (CCR-REQ-2, CCR-REQ-8)", () => {
  it("[CCR-AC-1] reusing a live terminal never re-sends the brief: it degrades to none", () => {
    expect(effectiveKickoff("brief", true)).toBe("none")
  })

  it("[CCR-AC-1] a new session keeps the full brief", () => {
    expect(effectiveKickoff("brief", false)).toBe("brief")
  })

  it("[CCR-AC-1] explicit kick-offs (human reopen: resume-note / none) are untouched either way", () => {
    for (const reuse of [true, false]) {
      expect(effectiveKickoff("resume-note", reuse)).toBe("resume-note")
      expect(effectiveKickoff("none", reuse)).toBe("none")
    }
  })
})

describe("RUNNER_CWD — the single boot cwd (Pablo, 2-nov)", () => {
  it("is /workspace: every runner session — fresh or resumed — boots there", () => {
    expect(RUNNER_CWD).toBe("/workspace")
  })

  it("a resume launch never changes the boot cwd: same options as a fresh one plus --resume", () => {
    const base = {
      mcpUrl: "http://host.docker.internal:3000/mcp/tasks",
      token: TOKEN,
      nodeId: "tn_task1",
      systemPrompt: "contract",
    }
    // The cwd of the open is the terminal.create payload's, not the launch
    // options' — resumeLaunch must not smuggle a directory anywhere.
    const fresh = runnerLaunch(base)
    const resumed = resumeLaunch({ ...base, sessionId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890" })
    expect(JSON.stringify(resumed)).not.toMatch(/workspace\/teros|--cwd|\bcd\b/)
    expect(resumed.args).toEqual([...fresh.args, "--resume", "a1b2c3d4-e5f6-7890-abcd-ef1234567890"])
  })
})

describe("resume fallback + watch resilience (31-oct / 2-nov incidents)", () => {
  it("a failed --resume boot falls back to a fresh session", () => {
    expect(shouldFallbackToFresh(true, new Error("terminal.wait: Claude Code did not become ready (timeout)"))).toBe(true)
  })
  it("a fresh boot failure is not retried (no loop)", () => {
    expect(shouldFallbackToFresh(false, new Error("timeout"))).toBe(false)
  })
  it("a missing sign-in is not retried fresh either", () => {
    expect(shouldFallbackToFresh(true, new Error("Claude Code needs a sign-in in the terminal (login)"))).toBe(false)
  })
  it("only a vanished terminal is final for the watch; INTERNAL_ERROR is transient", () => {
    expect(isTerminalGone(new Error("terminal.wait: TERMINAL_NOT_FOUND x"))).toBe(true)
    expect(isTerminalGone(new Error("terminal.wait: INTERNAL_ERROR boom"))).toBe(false)
  })
})

describe("running flag for the Todo row dot (TODOAP-REQ-8/20 parity)", () => {
  function fake() {
    const updates: Array<{ filter: Record<string, unknown>; update: Record<string, any> }> = []
    const broadcasts: string[] = []
    const db = {
      collection: () => ({
        findOneAndUpdate: async (filter: Record<string, unknown>, update: Record<string, any>) => {
          updates.push({ filter, update })
          return { nodeId: "tn_task1", running: update.$set.running }
        },
      }),
    }
    const runner = new ClaudeCodeRunner({
      db,
      broadcast: async (_ws: string, n: { running: boolean }) => void broadcasts.push(String(n.running)),
    } as never)
    return { runner, updates, broadcasts }
  }

  it("start: running=true only guarded on a working task that is not already running", async () => {
    const { runner, updates, broadcasts } = fake()
    await runner.setRunning("ws_1", "tn_task1", true)
    expect(updates[0].update.$set.running).toBe(true)
    expect(updates[0].filter.state).toBe("working")
    expect(updates[0].filter.running).toEqual({ $ne: true })
    expect(broadcasts).toEqual(["true"])
  })

  it("stop: running=false guarded by the session's terminal so a stale watch cannot clear a newer one", async () => {
    const { runner, updates, broadcasts } = fake()
    await runner.setRunning("ws_1", "tn_task1", false, "term_ccr_x")
    expect(updates[0].update.$set.running).toBe(false)
    expect(updates[0].filter["runner.terminalId"]).toBe("term_ccr_x")
    expect(updates[0].filter.running).toBe(true)
    expect(broadcasts).toEqual(["false"])
  })

  it("hasWatch is false when no watch follows the task", () => {
    expect(new ClaudeCodeRunner({} as never).hasWatch("tn_task1")).toBe(false)
  })
})

describe("the runner sets up Claude Code itself (TOM-REQ-27)", () => {
  it("[TOM-AC-27] its setup installs the state hooks, the onboarding and the trust of its cwd, and the key approval", () => {
    const setup = claudeSetupScript("/workspace")
    expect(setup).toContain("/app-data/bin/teros-agent-state")
    expect(setup).toContain(".claude/settings.json")
    expect(setup).toContain("hasCompletedOnboarding")
    expect(setup).toContain('"/workspace"')
    expect(setup).toContain("/app-data/bin/teros-claude-approve-key")
  })

  it("[TOM-AC-27] the launch approves the session's key from its environment, installs Claude Code when missing, then starts it", () => {
    const line = claudeLaunchCommand()
    expect(line).toMatch(/^\/app-data\/bin\/teros-claude-approve-key; /)
    expect(line).toContain("curl -fsSL https://claude.ai/install.sh | bash")
    expect(line).toMatch(/; claude$/)
  })

  it("[TOM-AC-27] the wake line resumes the conversation the hooks reported when its transcript is there, else a fresh claude, never --continue", () => {
    const line = claudeWakeLine()
    expect(line).toContain('/projects/*/"$TEROS_AGENT_SESSION".jsonl')
    expect(line).toContain('then claude --resume "$TEROS_AGENT_SESSION"; else claude; fi')
    expect(line).not.toContain("--continue")
    expect(line).not.toContain("clear")
  })

  it("[TOM-AC-27] the agent-state hook records Claude Code's session id on its pane", () => {
    if (spawnSync("sh", ["-c", "command -v jq"]).status !== 0) return
    const dir = `/tmp/teros-hook-test-${process.pid}`
    spawnSync("mkdir", ["-p", dir])
    spawnSync("sh", [
      "-c",
      `printf '#!/bin/sh\\necho "$@" >> ${dir}/calls\\n' > ${dir}/tmux; printf '#!/bin/sh\\nshift; exec "$@"\\n' > ${dir}/timeout; chmod +x ${dir}/tmux ${dir}/timeout`,
    ])
    const r = spawnSync("bash", ["-c", AGENT_STATE_SCRIPT, "teros-agent-state", "idle"], {
      input: JSON.stringify({ session_id: "abc-123-def", hook_event_name: "SessionStart" }),
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TMUX_PANE: "%7" },
      encoding: "utf8",
    })
    expect(r.status).toBe(0)
    const calls = spawnSync("cat", [`${dir}/calls`], { encoding: "utf8" }).stdout
    spawnSync("rm", ["-rf", dir])
    expect(calls).toContain("set -p -t %7 @agent_session abc-123-def")
  })
})

describe("the watch and the terminal (CCR-REQ-2, CCR-REQ-6, specs/013-runner-terminal-wait)", () => {
  type Reply = Record<string, unknown> | Error
  function watchHarness(opts: {
    state?: string
    replies: (n: number) => Reply | Promise<Reply>
    refuseWrite?: (n: number) => boolean
  }) {
    const node: Record<string, unknown> = {
      workspaceId: "ws_1",
      nodeId: "tn_task1",
      state: opts.state ?? "working",
      runner: { kind: "claude-code", terminalId: "term_ccr_x" },
    }
    const logs: string[] = []
    const writes: Array<Record<string, unknown>> = []
    const waitAt: number[] = []
    const waitParams: Array<Record<string, unknown>> = []
    let attempts = 0
    let waits = 0
    let live = 0
    let maxLive = 0
    const db = {
      collection: () => ({
        findOne: async () => ({ ...node }),
        findOneAndUpdate: async (_f: unknown, update: Record<string, any>) => {
          if (update.$push?.log) logs.push(String(update.$push.log.text))
          return { ...node }
        },
      }),
    }
    const wsRouter = {
      async dispatch(ws: { send(p: string): void }, _ctx: unknown, _id: string, action: string, params: Record<string, unknown>) {
        let data: Reply = { ok: true }
        if (action === "terminal.wait") {
          waitAt.push(Date.now())
          waitParams.push(params)
          live++
          maxLive = Math.max(maxLive, live)
          try {
            data = await opts.replies(++waits)
          } finally {
            live--
          }
        } else if (action === "terminal.write") {
          if (opts.refuseWrite?.(++attempts)) {
            ws.send(JSON.stringify({ type: "error", code: "WHEEL_HELD", message: "a person drives" }))
            return
          }
          writes.push(params)
        }
        if (data instanceof Error)
          ws.send(JSON.stringify({ type: "error", code: "TERMINAL_NOT_FOUND", message: data.message }))
        else ws.send(JSON.stringify({ type: "response", data }))
      },
    }
    const runner = new ClaudeCodeRunner({ db, wsRouter, broadcast: async () => {}, mcpUrl: "" } as never)
    const watch = (kickoff?: string) =>
      (runner as unknown as { watch(w: Record<string, unknown>): Promise<void> }).watch({
        kind: "task",
        workspaceId: "ws_1",
        nodeId: "tn_task1",
        terminalId: "term_ccr_x",
        agentId: "ag_1",
        ctx: {},
        ...(kickoff ? { kickoff } : {}),
      })
    return { runner, node, logs, writes, waitAt, waitParams, watch, waits: () => waits, maxLive: () => maxLive }
  }
  const turn = (reason: string) => ({ met: reason !== "timeout", reason, alive: true, command: "claude", agentState: null })
  const gone = new Error("Terminal term_ccr_x not found")

  function recordTimers() {
    const original = globalThis.setTimeout
    const delays: number[] = []
    globalThis.setTimeout = ((cb: () => void, ms?: number) => {
      delays.push(ms ?? 0)
      return original(cb, 0)
    }) as typeof setTimeout
    return { delays, restore: () => void (globalThis.setTimeout = original) }
  }

  it("[CCR-AC-1] a kick-off left unsent in the input box (turn: not-started) gets its Enter first, and nothing typed twice", async () => {
    const h = watchHarness({
      replies: (n) => (n === 1 ? turn("not-started") : n === 2 ? turn("done") : gone),
    })
    h.node.state = "working"
    const timers = recordTimers()
    try {
      await h.watch("THE BRIEF")
    } finally {
      timers.restore()
    }
    expect(h.writes[0]).toMatchObject({ data: "", sendEnter: true, agentId: "ag_1" })
    expect(h.writes.filter((w) => w.data === "THE BRIEF")).toHaveLength(0)
    expect(h.logs.some((l) => /did not take the kick-off/i.test(l))).toBe(true)
  })

  it("[CCR-AC-1] the kick-off is never typed twice: still not-started after the Enter is a turn that ended, and the reminder gets the same one Enter", async () => {
    const h = watchHarness({
      replies: (n) => (n <= 6 ? turn("not-started") : gone),
    })
    const timers = recordTimers()
    try {
      await h.watch("THE BRIEF")
    } finally {
      timers.restore()
    }
    expect(h.writes.map((w) => w.data)).toEqual(["", REMINDER_MESSAGE, ""])
    expect(h.logs).toContain("Claude Code ended its turn without delivering; the task stays in progress")
  })

  it("[CCR-AC-6] a task moved out of working (pending) ends the watch instead of spinning", async () => {
    const h = watchHarness({ state: "pending", replies: (n) => (n <= 300 ? turn(n % 2 ? "done" : "not-started") : gone) })
    const timers = recordTimers()
    try {
      await h.watch()
    } finally {
      timers.restore()
    }
    expect(h.waits()).toBe(1)
    expect(h.writes).toHaveLength(0)
    expect(h.logs.some((l) => /watch ended: the task is pending/i.test(l))).toBe(true)
  })

  it("[CCR-AC-6] with a person at the wheel nothing is spent or logged as sent; the Enter goes once the wheel is free", async () => {
    const h = watchHarness({
      replies: (n) => (n <= 3 ? turn("not-started") : n === 4 ? turn("done") : gone),
      refuseWrite: (n) => n <= 2,
    })
    h.node.state = "review"
    const timers = recordTimers()
    try {
      await h.watch("THE BRIEF")
    } finally {
      timers.restore()
    }
    expect(h.writes).toEqual([expect.objectContaining({ data: "", sendEnter: true })])
    expect(h.logs.filter((l) => /pressed Enter/.test(l))).toHaveLength(1)
    expect(h.logs.some((l) => /Reminder sent/.test(l))).toBe(false)
    expect(timers.delays.filter((ms) => ms >= WATCH_RETRY_MS).length).toBeGreaterThanOrEqual(2)
  })

  it("[CCR-AC-6] not-started with nothing to resend on a working task: one reminder, then the watch ends", async () => {
    const h = watchHarness({ replies: (n) => (n <= 50 ? turn("not-started") : gone) })
    const timers = recordTimers()
    try {
      await h.watch()
    } finally {
      timers.restore()
    }
    expect(h.writes.map((w) => w.data)).toEqual([REMINDER_MESSAGE, ""])
    expect(h.waits()).toBe(3)
    expect(h.logs).toContain("Claude Code ended its turn without delivering; the task stays in progress")
  })

  it("[CCR-AC-6] waits that answer at once with nothing to act on are spaced WATCH_RETRY_MS apart", async () => {
    const h = watchHarness({ replies: (n) => (n <= 4 ? turn(n % 2 ? "timeout" : "driver") : gone) })
    const timers = recordTimers()
    try {
      await h.watch()
    } finally {
      timers.restore()
    }
    expect(h.waits()).toBe(5)
    expect(timers.delays.filter((ms) => ms >= WATCH_RETRY_MS).length).toBeGreaterThanOrEqual(4)
  })

  it("[CCR-AC-6] a block already recorded, answered again at once, is not a spin: the waits are spaced", async () => {
    const h = watchHarness({ state: "blocked", replies: (n) => (n <= 3 ? turn("blocked") : gone) })
    const timers = recordTimers()
    try {
      await h.watch()
    } finally {
      timers.restore()
    }
    expect(h.waits()).toBe(4)
    expect(timers.delays.filter((ms) => ms >= WATCH_RETRY_MS).length).toBeGreaterThanOrEqual(3)
    expect(h.writes).toHaveLength(0)
    expect(h.waitParams.slice(1).every((p) => p.sinceNow === true)).toBe(true)
  })

  it("[CCR-AC-1] a second open of a session already watched starts no second watch", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const h = watchHarness({
      replies: async (n) => {
        if (n === 1) {
          await gate
          return gone
        }
        return gone
      },
    })
    const first = h.watch()
    await new Promise((r) => setTimeout(r, 5))
    const second = h.watch()
    await new Promise((r) => setTimeout(r, 5))
    expect(h.maxLive()).toBe(1)
    release()
    await Promise.all([first, second])
    expect(h.waits()).toBe(1)
    expect(h.runner.hasWatch("tn_task1")).toBe(false)
  })
})

describe("runner stability (specs/014-runner-stability)", () => {
  type Reply = Record<string, unknown> | Error
  interface Pane {
    command: string | null
    createdAt: number
    agentState: Record<string, unknown> | null
    driver?: { kind: string; id?: string } | null
    viewers?: number
  }
  const MIN = 60_000
  const claudePane = (extra: Partial<Pane> = {}): Pane => ({
    command: "2.1.325",
    createdAt: Date.now(),
    agentState: { state: "done" },
    ...extra,
  })
  const gone = () => new Error("TERMINAL_NOT_FOUND gone")
  const claudeTurn = (reason: string, state: string) => ({
    met: reason !== "timeout",
    reason,
    alive: true,
    command: "2.1.325",
    agentState: { state },
  })

  function stab(
    opts: {
      node?: Record<string, unknown>
      panes?: Record<string, Pane>
      turns?: (n: number) => Reply | Promise<Reply>
      ready?: () => Reply | Promise<Reply>
      refusePastes?: number
      goneAfterPastes?: number
      pasteErrorCode?: string
      deadResume?: boolean
      honestReady?: boolean
    } = {},
  ) {
    const node: Record<string, any> = { ...task(), ...(opts.node ?? {}) }
    const panes: Record<string, Pane> = { ...(opts.panes ?? {}) }
    const logs: string[] = []
    const calls: Array<{ action: string; params: Record<string, any> }> = []
    let turns = 0
    let pastes = 0
    let removed = false
    let live = 0
    let maxLive = 0
    const setPath = (key: string, value: unknown) => {
      const parts = key.split(".")
      let o = node
      for (const p of parts.slice(0, -1)) o = o[p] ??= {}
      o[parts[parts.length - 1]] = value
    }
    const db = {
      collection: (name: string) => ({
        findOne: async () =>
          name === "apps" ? { appId: "app_bash" } : removed ? null : JSON.parse(JSON.stringify(node)),
        insertOne: async () => ({}),
        findOneAndUpdate: async (_f: unknown, update: Record<string, any>) => {
          for (const [k, v] of Object.entries(update.$set ?? {})) setPath(k, v)
          for (const k of Object.keys(update.$unset ?? {})) setPath(k, undefined)
          if (update.$push?.log) logs.push(String(update.$push.log.text))
          return JSON.parse(JSON.stringify(node))
        },
      }),
    }
    const wsRouter = {
      async dispatch(
        ws: { send(p: string): void },
        _ctx: unknown,
        _id: string,
        action: string,
        params: Record<string, any>,
      ) {
        calls.push({ action, params })
        const reply = (data: Reply) =>
          data instanceof Error
            ? ws.send(JSON.stringify({ type: "error", code: data.message.split(" ")[0], message: data.message }))
            : ws.send(JSON.stringify({ type: "response", data }))
        if (action === "terminal.create") {
          const dead = opts.deadResume && params.launch?.args?.includes("--resume")
          panes[params.terminalId] = dead
            ? { command: "bash", createdAt: Date.now(), agentState: null }
            : { command: "2.1.325", createdAt: Date.now(), agentState: { state: "idle" } }
          return reply({ ok: true })
        }
        if (action === "terminal.destroy") {
          delete panes[params.terminalId]
          return reply({ ok: true })
        }
        if (action === "terminal.status") {
          const p = panes[params.terminalId]
          return reply(p ? { status: { lifecycle: "live", agentSession: "sess-0001-abcd", ...p } } : gone())
        }
        if (action === "terminal.write") {
          if (params.paste && opts.goneAfterPastes !== undefined && pastes >= opts.goneAfterPastes)
            return reply(opts.pasteErrorCode ? new Error(`${opts.pasteErrorCode} host hiccup`) : gone())
          if (params.paste && (opts.refusePastes ?? 0) > pastes++) return reply(new Error("WHEEL_HELD Dev is typing"))
          return reply({ ok: true })
        }
        if (action === "terminal.wait" && params.until === "exit") {
          const p = panes[params.terminalId]
          return reply(
            p && !["bash", "sh", "zsh"].includes(p.command ?? "")
              ? { met: false, reason: "timeout", alive: true, command: p.command, agentState: p.agentState }
              : { met: true, reason: "exited", alive: true, command: "bash", agentState: null },
          )
        }
        if (action === "terminal.wait" && params.until === "ready" && opts.honestReady && panes[params.terminalId]?.command === "bash")
          return
        if (action === "terminal.wait" && params.until === "ready")
          return reply(
            await (opts.ready?.() ?? { met: true, reason: "ready", alive: true, command: "2.1.325", agentState: { state: "idle" } }),
          )
        if (action === "terminal.wait") {
          live++
          maxLive = Math.max(maxLive, live)
          try {
            return reply(await (opts.turns?.(++turns) ?? gone()))
          } finally {
            live--
          }
        }
        return reply({ ok: true })
      },
    }
    const runner = new ClaudeCodeRunner({ db, wsRouter, broadcast: async () => {}, mcpUrl: "http://mcp" } as never)
    const watch = (terminalId = "term_ccr_x", kind = "task") =>
      (runner as unknown as { watch(w: Record<string, unknown>): Promise<void> }).watch({
        kind,
        workspaceId: "ws_1",
        nodeId: "tn_task1",
        terminalId,
        agentId: "ag_1",
        ctx: {},
      })
    const start = () => runner.startTask("ws_1", JSON.parse(JSON.stringify(node)), "ag_1", "u_1")
    const created = () => calls.filter((c) => c.action === "terminal.create")
    const destroyed = () => calls.filter((c) => c.action === "terminal.destroy").map((c) => c.params.terminalId)
    const settle = async () => {
      for (let i = 0; i < 50 && runner.hasWatch("tn_task1"); i++) await new Promise((r) => setTimeout(r, 1))
    }
    const remove = () => void (removed = true)
    return { runner, node, panes, logs, calls, watch, start, created, destroyed, settle, remove, maxLive: () => maxLive }
  }

  function fastTimers() {
    const original = globalThis.setTimeout
    globalThis.setTimeout = ((cb: () => void) => original(cb, 0)) as typeof setTimeout
    return () => void (globalThis.setTimeout = original)
  }

  it("[CCR-AC-6] Claude Code under its version-named binary (2.1.325) is alive: its turn end is not 'session ended'", async () => {
    const h = stab({
      node: { state: "review", runner: { kind: "claude-code", terminalId: "term_ccr_x" } },
      turns: (n) => (n === 1 ? claudeTurn("done", "done") : gone()),
    })
    await h.watch()
    expect(h.logs).not.toContain("Claude Code session ended")
    expect(h.logs).toContain("Claude Code finished")
  })

  it("[CCR-AC-1] a live session past the boot grace, running 2.1.325, is reused: no second terminal", async () => {
    const h = stab({
      node: { runner: { kind: "claude-code", terminalId: "term_ccr_old", sessionId: "sess-0001-abcd" } },
      panes: { term_ccr_old: { command: "2.1.325", createdAt: Date.now() - 10 * MIN, agentState: { state: "working" } } },
    })
    await h.start()
    await h.settle()
    expect(h.created()).toHaveLength(0)
    expect(h.logs.some((l) => /still alive/.test(l))).toBe(true)
  })

  it("[CCR-AC-1] a young pane back at the shell with no hook state is dead: a new session opens on the conversation", async () => {
    const h = stab({
      node: { runner: { kind: "claude-code", terminalId: "term_ccr_dead", sessionId: "sess-dead-0001" } },
      panes: { term_ccr_dead: { command: "bash", createdAt: Date.now(), agentState: null } },
    })
    await h.start()
    await h.settle()
    expect(h.created()).toHaveLength(1)
    expect(h.created()[0].params.launch.args).toContain("--resume")
  })

  it("[CCR-AC-1] a task holds its session while its open is in flight and while a watch follows it, not after", async () => {
    let ready: (r: Reply) => void = () => {}
    let turn: (r: Reply) => void = () => {}
    const h = stab({
      ready: () => new Promise<Reply>((r) => (ready = r)),
      turns: () => new Promise<Reply>((r) => (turn = r)),
    })
    expect(h.runner.holds("ws_1", "tn_task1")).toBe(false)
    const opening = h.start()
    await new Promise((r) => setTimeout(r, 5))
    expect(h.runner.holds("ws_1", "tn_task1")).toBe(true)
    expect(h.runner.holds("ws_1", "tn_other")).toBe(false)
    ready({ met: true, reason: "ready", alive: true, command: "2.1.325", agentState: { state: "idle" } })
    await opening
    await new Promise((r) => setTimeout(r, 5))
    expect(h.runner.holds("ws_1", "tn_task1")).toBe(true)
    turn(gone())
    await h.settle()
    expect(h.runner.holds("ws_1", "tn_task1")).toBe(false)
  })

  for (const [state, note] of [
    ["done", "Claude Code accepted the task"],
    ["working", "Claude Code sent the task back"],
  ]) {
    it(`[CCR-AC-9] a decided review (task now ${state}) closes the review terminal`, async () => {
      const h = stab({
        node: { state, runner: { kind: "claude-code", terminalId: "term_ccr_x", reviewTerminalId: "term_ccr_rev" } },
        panes: { term_ccr_rev: claudePane() },
        turns: (n) => (n === 1 ? claudeTurn("done", "done") : gone()),
      })
      await h.watch("term_ccr_rev", "review")
      expect(h.logs).toContain(note)
      expect(h.destroyed()).toEqual(["term_ccr_rev"])
    })
  }

  for (const [state, closes] of [
    ["done", true],
    ["cancelled", true],
    ["review", true],
  ] as const) {
    it(`[CCR-AC-9] a task watch that sees ${state} ${closes ? "closes" : "keeps"} its terminal`, async () => {
      const h = stab({
        node: { state, runner: { kind: "claude-code", terminalId: "term_ccr_x" } },
        panes: { term_ccr_x: claudePane() },
        turns: (n) => (n === 1 ? claudeTurn("done", "done") : gone()),
      })
      await h.watch()
      expect(h.logs).toContain("Claude Code finished")
      expect(h.destroyed()).toEqual(closes ? ["term_ccr_x"] : [])
    })
  }

  it("[CCR-AC-9] closing a task's sessions destroys the terminals no watch follows", async () => {
    let turn: (r: Reply) => void = () => {}
    const h = stab({
      node: { state: "done", runner: { kind: "claude-code", terminalId: "term_ccr_x", reviewTerminalId: "term_ccr_rev" } },
      panes: { term_ccr_x: claudePane(), term_ccr_rev: claudePane() },
      turns: () => new Promise<Reply>((r) => (turn = r)),
    })
    const watching = h.watch()
    await new Promise((r) => setTimeout(r, 5))
    await h.runner.closeSessions("ws_1", JSON.parse(JSON.stringify(h.node)), "ag_1", "u_1")
    expect(h.destroyed()).toEqual(["term_ccr_rev"])
    turn(gone())
    await watching
  })

  it("[CCR-AC-1] a person holding the wheel at boot (kick-off refused with WHEEL_HELD) does not fail the open: the terminal stays and the watch starts", async () => {
    let turn: (r: Reply) => void = () => {}
    const h = stab({ refusePastes: 2, turns: () => new Promise<Reply>((r) => (turn = r)) })
    const restore = fastTimers()
    try {
      await h.start()
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1))
      expect(h.created()).toHaveLength(1)
      expect(h.destroyed()).toEqual([])
      expect(h.runner.hasWatch("tn_task1")).toBe(true)
      expect(h.logs.some((l) => /Claude Code started in terminal/.test(l))).toBe(true)
      const typed = h.calls.filter((c) => c.action === "terminal.write" && c.params.paste).map((c) => c.params.data)
      expect(typed).toHaveLength(3)
      expect(typed[2]).toBe(typed[0])
      expect(typed[2]).toContain("Ship the thing")
      expect(typed).not.toContain(REMINDER_MESSAGE)
      turn(gone())
      await h.settle()
    } finally {
      restore()
    }
  })

  it("[CCR-AC-1] any other kick-off failure still fails the open", async () => {
    const h = stab({ ready: () => ({ met: false, reason: "timeout", alive: true, command: "bash", agentState: null }) })
    await expect(h.start()).rejects.toThrow(/did not become ready/)
    expect(h.destroyed()).toHaveLength(1)
  })

  it("[CCR-AC-2] reopening a gone session answers once the terminal exists, before Claude Code is ready", async () => {
    let ready: (r: Reply) => void = () => {}
    const h = stab({
      node: { runner: { kind: "claude-code", terminalId: "term_ccr_gone", sessionId: "sess-0001-abcd" } },
      ready: () => new Promise<Reply>((r) => (ready = r)),
    })
    const reopen = h.runner.reopenTerminal("ws_1", JSON.parse(JSON.stringify(h.node)), "ag_1", "u_1")
    const answer = await Promise.race([reopen, new Promise((r) => setTimeout(() => r("still waiting"), 50))])
    expect(answer).toEqual({ terminalId: h.created()[0]?.params.terminalId, resumed: true })
    expect(h.created()[0].params.reveal).toBe(true)
    ready({ met: true, reason: "ready", alive: true, command: "2.1.325", agentState: { state: "idle" } })
    await reopen
    await h.settle()
  })

  it("[CCR-AC-9] a killed Claude's pane (shell in the foreground) with a stale hook state is dead: a new session opens on the conversation", async () => {
    const h = stab({
      node: { runner: { kind: "claude-code", terminalId: "term_ccr_oom", sessionId: "sess-dead-0001" } },
      panes: { term_ccr_oom: { command: "bash", createdAt: Date.now() - 10 * MIN, agentState: { state: "working" } } },
    })
    await h.start()
    await h.settle()
    expect(h.created()).toHaveLength(1)
    expect(h.created()[0].params.launch.args).toContain("--resume")
  })

  it("[CCR-AC-9] a wait that answers with a shell in the foreground ends the watch, whatever hook state is left", async () => {
    const h = stab({
      node: { runner: { kind: "claude-code", terminalId: "term_ccr_x" } },
      turns: (n) =>
        n === 1 ? { met: false, reason: "timeout", alive: true, command: "bash", agentState: { state: "working" } } : gone(),
    })
    await h.watch()
    expect(h.logs).toContain("Claude Code session ended")
  })

  for (const state of ["review", "done", "cancelled"]) {
    it(`[CCR-AC-9] a person opening the terminal of a ${state} task gets it with no kick-off and no watch`, async () => {
      const h = stab({
        node: { state, runner: { kind: "claude-code", terminalId: "term_ccr_gone", sessionId: "sess-0001-abcd" } },
        turns: () => claudeTurn("done", "done"),
      })
      const opened = await h.runner.reopenTerminal("ws_1", JSON.parse(JSON.stringify(h.node)), "ag_1", "u_1")
      await new Promise((r) => setTimeout(r, 5))
      expect(opened.terminalId).toBe(h.created()[0].params.terminalId)
      expect(h.calls.filter((c) => c.action === "terminal.write" && c.params.paste)).toHaveLength(0)
      expect(h.runner.hasWatch("tn_task1")).toBe(false)
      expect(h.destroyed()).toEqual([])
    })
  }

  for (const [who, pane] of [
    ["a person drives it", { driver: { kind: "human", id: "u_1" } }],
    ["a person has it on screen", { viewers: 1 }],
  ] as const) {
    it(`[CCR-AC-9] a finished task's terminal is not closed while ${who}`, async () => {
      const h = stab({
        node: { state: "done", runner: { kind: "claude-code", terminalId: "term_ccr_x", reviewTerminalId: "term_ccr_rev" } },
        panes: { term_ccr_x: claudePane(pane), term_ccr_rev: claudePane(pane) },
        turns: (n) => (n === 1 ? claudeTurn("done", "done") : gone()),
      })
      await h.watch()
      await h.runner.closeSessions("ws_1", JSON.parse(JSON.stringify(h.node)), "ag_1", "u_1")
      expect(h.destroyed()).toEqual([])
    })
  }

  it("[CCR-AC-9] a watch that ends another way (the session ended) on a task in review still closes its terminal", async () => {
    const h = stab({
      node: { state: "review", runner: { kind: "claude-code", terminalId: "term_ccr_x" } },
      panes: { term_ccr_x: claudePane({ command: "bash", agentState: null }) },
      turns: () => ({ met: true, reason: "exited", alive: true, command: "bash", agentState: null }),
    })
    await h.watch()
    expect(h.logs).toContain("Claude Code session ended")
    expect(h.destroyed()).toEqual(["term_ccr_x"])
  })

  it("[CCR-AC-2] reopening while autoplay's open is in flight answers once that open has its terminal, and reveals it", async () => {
    let ready: (r: Reply) => void = () => {}
    const h = stab({ ready: () => new Promise<Reply>((r) => (ready = r)) })
    const booting = h.start()
    await new Promise((r) => setTimeout(r, 5))
    const reopen = h.runner.reopenTerminal("ws_1", JSON.parse(JSON.stringify(h.node)), "ag_1", "u_1")
    const answer = await Promise.race([reopen, new Promise((r) => setTimeout(() => r("still waiting"), 50))])
    const id = h.created()[0]?.params.terminalId
    expect(answer).toEqual({ terminalId: id, resumed: false })
    expect(h.created()).toHaveLength(1)
    expect(h.calls.some((c) => c.action === "terminal.reveal" && c.params.terminalId === id)).toBe(true)
    ready({ met: true, reason: "ready", alive: true, command: "2.1.325", agentState: { state: "idle" } })
    await booting
    await h.settle()
  })

  it("[CCR-AC-1] a held brief is dropped when the task left working: nothing is typed into a cancelled task", async () => {
    const h = stab({ node: { state: "cancelled" }, refusePastes: 1 })
    const restore = fastTimers()
    try {
      await h.start()
      await h.settle()
    } finally {
      restore()
    }
    expect(h.calls.filter((c) => c.action === "terminal.write" && c.params.paste)).toHaveLength(1)
    expect(h.runner.hasWatch("tn_task1")).toBe(false)
  })

  it("[CCR-AC-1] a held brief whose terminal is gone ends the watch: the slot is freed", async () => {
    const h = stab({ refusePastes: 1, goneAfterPastes: 1 })
    const restore = fastTimers()
    try {
      await h.start()
      await h.settle()
    } finally {
      restore()
    }
    expect(h.calls.filter((c) => c.action === "terminal.write" && c.params.paste)).toHaveLength(2)
    expect(h.calls.filter((c) => c.action === "terminal.wait" && c.params.until === "turn")).toHaveLength(0)
    expect(h.logs).toContain("Claude Code session ended")
    expect(h.runner.holds("ws_1", "tn_task1")).toBe(false)
  })

  it("[CCR-AC-7] a review session whose kick-off was held at boot gets the review kick-off once the wheel is free, not the reminder", async () => {
    let turn: (r: Reply) => void = () => {}
    const h = stab({ node: { state: "review" }, refusePastes: 1, turns: () => new Promise<Reply>((r) => (turn = r)) })
    const restore = fastTimers()
    try {
      await h.runner.startReview("ws_1", JSON.parse(JSON.stringify(h.node)), "ag_1", "u_1")
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1))
      const typed = h.calls.filter((c) => c.action === "terminal.write" && c.params.paste).map((c) => c.params.data)
      expect(typed).toHaveLength(2)
      expect(typed[1]).toBe(typed[0])
      expect(typed[1]).toContain("reviewer")
      turn(gone())
      await new Promise((r) => setTimeout(r, 5))
    } finally {
      restore()
    }
  })

  it("[CCR-AC-1] a held brief stops on any write error other than a held wheel: the watch ends and frees the slot", async () => {
    const h = stab({ refusePastes: 1, goneAfterPastes: 1, pasteErrorCode: "INTERNAL_ERROR" })
    const restore = fastTimers()
    try {
      await h.start()
      await h.settle()
    } finally {
      restore()
    }
    expect(h.calls.filter((c) => c.action === "terminal.write" && c.params.paste)).toHaveLength(2)
    expect(h.calls.filter((c) => c.action === "terminal.wait" && c.params.until === "turn")).toHaveLength(0)
    expect(h.runner.holds("ws_1", "tn_task1")).toBe(false)
  })

  it("[CCR-AC-2] a --resume whose Claude is gone right after ready is a failed resume: the shell pane goes, the dead id is dropped, a fresh session gets the brief", async () => {
    const h = stab({
      deadResume: true,
      node: { runner: { kind: "claude-code", terminalId: "term_ccr_gone", sessionId: "sess-dead-0001" } },
    })
    await h.start()
    await h.settle()
    const [resumed, fresh] = h.created()
    expect(h.created()).toHaveLength(2)
    expect(resumed.params.launch.args).toContain("--resume")
    expect(fresh.params.launch.args).not.toContain("--resume")
    expect(h.destroyed()).toEqual([resumed.params.terminalId])
    const typed = h.calls.filter((c) => c.action === "terminal.write" && c.params.paste)
    expect(typed).toHaveLength(1)
    expect(typed[0].params.terminalId).toBe(fresh.params.terminalId)
    expect(h.logs.some((l) => /started FRESH/.test(l))).toBe(true)
    expect(h.logs.some((l) => /resumed \(--resume/.test(l))).toBe(false)
    expect(h.node.runner.terminalId).toBe(fresh.params.terminalId)
  })

  for (const state of ["review", "done"]) {
    it(`[CCR-AC-9] the To Do button on a ${state} task whose transcript is missing: a fresh session at once, nothing typed, the dead id dropped, one log line`, async () => {
      const h = stab({
        deadResume: true,
        honestReady: true,
        node: { state, runner: { kind: "claude-code", terminalId: "term_ccr_gone", sessionId: "sess-dead-0001" } },
      })
      await h.runner.reopenTerminal("ws_1", JSON.parse(JSON.stringify(h.node)), "ag_1", "u_1")
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1))
      const [resumed, fresh] = h.created()
      expect(h.created()).toHaveLength(2)
      expect(fresh.params.launch.args).not.toContain("--resume")
      expect(fresh.params.reveal).toBe(true)
      expect(h.destroyed()).toEqual([resumed.params.terminalId])
      expect(h.calls.filter((c) => c.action === "terminal.write" && c.params.paste)).toHaveLength(0)
      expect(h.node.runner.terminalId).toBe(fresh.params.terminalId)
      expect(h.node.runner.sessionId).toBeUndefined()
      expect(h.logs.filter((l) => /started FRESH/.test(l))).toHaveLength(1)
      expect(h.logs).toHaveLength(1)
    })
  }

  it("[CCR-AC-9] a person's reopen of a finished task whose --resume fails opens fresh with nothing typed", async () => {
    const h = stab({
      deadResume: true,
      node: { state: "done", runner: { kind: "claude-code", terminalId: "term_ccr_gone", sessionId: "sess-dead-0001" } },
    })
    await h.runner.reopenTerminal("ws_1", JSON.parse(JSON.stringify(h.node)), "ag_1", "u_1")
    await new Promise((r) => setTimeout(r, 20))
    expect(h.created()).toHaveLength(2)
    expect(h.calls.filter((c) => c.action === "terminal.write" && c.params.paste)).toHaveLength(0)
    expect(h.runner.hasWatch("tn_task1")).toBe(false)
  })

  it("[CCR-AC-9] deleting a task while its watch runs closes its terminal when the watch ends", async () => {
    const h = stab({
      node: { runner: { kind: "claude-code", terminalId: "term_ccr_x" } },
      panes: { term_ccr_x: claudePane() },
      turns: (n) => {
        if (n === 1) {
          h.remove()
          return claudeTurn("done", "done")
        }
        return gone()
      },
    })
    await h.watch()
    expect(h.destroyed()).toEqual(["term_ccr_x"])
  })

  it("[CCR-AC-6] pure shell: Claude's Bash tool runs `sleep 120 && echo done` for 2 minutes while autoplay reopens the task — no 'session ended', no second terminal, one watch", async () => {
    let reopen: Promise<unknown> = Promise.resolve()
    const h = stab({
      turns: async (n) => {
        if (n === 1) return claudeTurn("timeout", "working")
        if (n === 2) {
          h.panes[h.node.runner.terminalId].createdAt = Date.now() - 4 * MIN
          reopen = h.start()
          await reopen
          return claudeTurn("timeout", "working")
        }
        if (n === 3) {
          h.node.state = "review"
          return claudeTurn("done", "done")
        }
        return gone()
      },
    })
    const restore = fastTimers()
    try {
      await h.start()
      await h.settle()
      await reopen
      await h.settle()
    } finally {
      restore()
    }
    expect(h.created()).toHaveLength(1)
    expect(h.logs).not.toContain("Claude Code session ended")
    expect(h.logs).toContain("Claude Code finished")
    expect(h.maxLive()).toBe(1)
  })
})
