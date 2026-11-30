# mca.teros.terminal

Terminal sessions a Teros agent drives while the user watches. The typical
scene: the user chats with their agent; the agent opens a shell in the
workspace's machine, installs and runs what the task needs (a coding agent CLI
included) and reports back, and the user sees every keystroke
in that session's **Terminal window** beside the chat. One window shows one
session: people open each session in
its own Teros window (a tab or a split), from the launcher or from the
window's "Sessions" list.

Sessions live in **terminal hosts**: `teros-term-*` containers cloned from the
Bash app's container (same image, workspace files, networks and limits), each
running a tmux server; a session is a tmux window. The sessions agents open
run in the workspace's shared host, and so do the shared terminals a person
opens; a person's personal terminals run in that person's own host, with a
private home. They survive backend restarts and
browser tabs. See `packages/backend/src/services/terminal/term-host.ts`.

## Sessions sleep, they don't expire

A session ends only when someone ends it (`terminal-destroy`, "End session" in
the window's ⋯ menu) or its shell exits; closing a window does not end it.
Idle sessions sleep instead (`pty-manager.ts`):

| State | When | What it costs | Coming back |
|---|---|---|---|
| `awake` | in use | the machine runs | — |
| `frozen` | every session of the workspace's machine idle 15 min (no input, no output, no viewer, no wait) — `TERMINAL_FREEZE_AFTER_MS` | `docker pause`: no CPU, memory kept | unpause, < 1 s, nothing lost |
| `sleeping` | frozen for 2 h — `TERMINAL_HIBERNATE_AFTER_MS` | each session saved (last 5k lines, cwd, title, what ran, the session id its program reported) in `terminal_sleeping_sessions`; the machine is removed | a new machine, same `terminalId`, the same cwd while it still exists (else `/workspace`; a session whose opener left a wake line comes back in its start cwd), the old output printed dimmed above a `— resumed after sleep —` line, the opener's setup run again and its wake line typed (with `TEROS_AGENT_SESSION`); anything else that was running (a dev server) is reported as not restarted |

A coding agent mid-turn prints (its spinner), so it never counts as idle.
Every tool that uses a session wakes it first and starts its answer with what
happened ("The session was asleep; it was woken first…"); after a wake from
sleep the tools wait until a restarted program is ready again before typing.
`terminal-list` shows `frozen` / `asleep for 3 h`; listing never wakes
anything. The old `pinned` option is accepted and ignored.

## How an agent drives a program

```
terminal-create  title="Fix the login bug"
  → "Opened shell session term_…"
terminal-run     command="npm i -g some-coding-cli && some-coding-cli -p \"$(cat task.md)\""
  → "Finished in 74.0 s." + output   (keys come from OPENAI_* / ANTHROPIC_* in the environment)
terminal-prompt  text="Find why /login 500s and fix it."   (an interactive program in front)
  → "mytool finished its turn (after 48.2 s). Its answer is on the screen below." + screen
  → or "mytool is waiting for an answer: "Overwrite config.json? [y/N]" …"
terminal-send-key keys=["y","enter"]  (answer what the screen shows)
terminal-wait    until="turn"         (instead of sleeping; repeat while it is still working)
```

- Every answer is plain text for the model: what happened, the rendered screen
  (as the user sees it — never escape codes) and the next step. The same data
  comes as `structuredContent` for scripts.
- Waits never sleep or poll from the agent's side: `terminal-wait` (and the
  waits inside `terminal-create` / `terminal-prompt` / `terminal-run`) use the
  program's own state reports (`teros-agent-state` → tmux pane option, ≤1 s,
  for a program its opener wired) or the screen heuristic for any other program, the pane's foreground command and output timing. Only
  what happens after the agent's last write counts, so the previous turn's
  `done` never ends a new wait. A wait that runs out is not an error: it says
  what is going on ("still working") and can be called again. Each tool call
  answers within 100 s (the backend gives an MCA call 120 s).
- `terminal-prompt` types the prompt (a multi-line one as one bracketed paste —
  a TUI would submit the first line otherwise), lets it land, checks the
  screen for a question, and only then presses Enter: an Enter sent blindly
  would answer a dialog the agent just opened. "Done" / "ready" are reported
  on a settled screen, and a menu or question on screen turns them into
  `blocked` with the question and the highlighted option. If the agent never starts working (~8 s, quiet
  screen), the answer is `not-started` instead of a long wait. An agent's key
  presses start its next wait, so the previous `blocked` is not reported again.
- `terminal-run` waits for the shell prompt to be back on the last screen row
  (a pure-bash loop keeps bash in the foreground and is not "finished").
- **Keys come from the environment**: every session an agent
  opens gets the workspace owner's providers as `OPENAI_BASE_URL`,
  `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` (or `ANTHROPIC_BASE_URL` with
  `ANTHROPIC_AUTH_TOKEN`) and `TEROS_MODELS`; a person's session gets nothing
  injected. A program that wants a sign-in instead is driven to its link or
  code and handed over to the person. Teros never asks for, stores or shares
  that sign-in.
- `show` (default true) asks the user's app to open or focus the window of the
  session (`terminal_sessions` event with reason `reveal`); `terminal-show`
  does it for an existing session. Every agent write is announced (reason
  `input`, `lastInput`).

## Agent control (the "Agent" switch)

Every session has one agent-control flag, shown as the switch in its window's
toolbar: **"Agent"** when on, **"Agent off"** when off (Spanish UI:
**"Agente"** / **"Agente off"**). It is on in a session an agent opens and off
in a session a person opens.

- **Off, in a session a person opened**: agents cannot list, read, write, wait
  on, rename or close it. It is not in `terminal-list`, and any
  tool on its id fails with `FORBIDDEN_TERMINAL`, which the tools turn into
  "ask the person to switch it to "Agent" in that session's Terminal window".
- **On**: the agent reads and types, except while a person typed there in the
  last 60 s. That write is refused with `WHEEL_HELD` ("<Name> is
  typing in this session. …"): an answer for the model, not a failed call.
  While an agent types, a person's keys are not sent; they switch it to
  "Agent off" to type.
- **In a session an agent opened**, a person can switch it off; the agent may
  type again once that person has typed nothing for 60 s. The
  agent's `terminal-wait` returns early when it happens (reason `driver`).
- An agent refused with `WHEEL_HELD` may ask with `terminal-request-control`:
  the person gets **"Allow"** / **"Keep off"** (**"Permitir"** /
  **"Mantener apagado"**) in the chat and in that session's window. One
  request per session, it ends after 10 minutes, and only who may switch the
  flag answers.
- `terminal-release-control` lets go when the person asks the agent to stop.
- A note the person left when switching "Agent" on (`handedBack` in the
  results) leads the agent's next tool answer: "<name> switched "Agent" on
  again: you may type. Their note: …" — once.
- Every tool call carries the calling agent's id (`agentId`, checked against
  the app's grants).

## Who sees a session

- A terminal lives in one of two spaces, fixed when it is opened.
  **Personal**: the person's own host and private home; only they see it. They
  can choose "Let the workspace watch", which is view only for the others
  **Shared**: the workspace's host and home; every write member
  sees it, types in it and can end it.
- A session an agent opens is always a shared terminal.
- An agent only reaches sessions of its own workspace, and among those only
  the ones agents opened and the ones whose "Agent" switch is on.

## Tools

| Tool | Backend action | Purpose |
|---|---|---|
| `-health-check` | — | Reports bridge WS status to the backend |
| `terminal-create` | `terminal.create` | Open a shell in the workspace's machine, shown in its own window in the user's app |
| `terminal-prompt` | `terminal.write` (paste) + `terminal.wait` turn | Give a coding agent a task and wait for its turn to end (done / blocked / needs-login / exited) |
| `terminal-wait` | `terminal.wait` | Wait for a state: `turn`, `ready`, `exit`, `quiet`, `text` — returns the screen |
| `terminal-run` | `terminal.write` + `terminal.wait` exit + `terminal.read` | Run a shell command, get its output |
| `terminal-screen` | `terminal.screen` + `terminal.status` | The screen as text with the agent state; `onlyChanges` for just the changed rows |
| `terminal-read` | `terminal.read` | Output log (tail or `since` cursor), carriage returns rendered |
| `terminal-write` | `terminal.write` | Low level: type text (+ Enter), pasted when multi-line |
| `terminal-send-key` | `terminal.input` | Keys and key sequences: enter, arrows, shift-tab, ctrl-<x>, alt-<x>, F-keys… |
| `terminal-wait-for` | `terminal.waitFor` | Regex on the output log (kept for compatibility) |
| `terminal-list` | `terminal.list` | The sessions the agent can reach (title, command, agent state, opener and visibility, the "Agent" switch, who is typing, watchers, frozen / asleep — never wakes) |
| `terminal-show` | `terminal.reveal` | Open or focus a session's own Terminal window in the user's app |
| `terminal-request-control` | `terminal.requestWheel` | Ask for control of a session while a person is typing in it; waits up to 90 s: granted / approved / denied / pending / busy / ended |
| `terminal-release-control` | `terminal.releaseWheel` | Let go of a session the agent is typing in |
| `terminal-destroy` | `terminal.destroy` | End a session; an id that doesn't exist is an error (`TERMINAL_NOT_FOUND`) |

## Architecture

```
agent ──HTTP /tools/call──▶ MCA process ──WS /mca (admin_request)──▶ backend terminal.* domain
                                                                          │
user Terminal window ◀──/ws/terminal (binary frames, snapshots)──────────┤  PtyManager
                                                                          │  one tmux control client
                                                                          ▼  per workspace (docker exec)
                                                   teros-term-<app> container: tmux server
                                                   (1 window = 1 session; screen, history, agent state)
```

- `terminal-screen` reads tmux's own grid (`capture-pane`): the screen as it is
  drawn, not the ANSI-stripped stream. Use it to drive TUIs; use
  `terminal-read`/`terminal-wait-for` for line-oriented commands.
- Agent writes wait (up to 5 s) while a person is typing in the same session,
  so keystrokes never interleave on one command line.

- The MCA process connects to the backend over WebSocket (`MCA_WS_URL`) and its
  tools translate to `terminal.*` WS actions. Authz is workspace-sovereign: the
  PTY belongs to the workspace owning the app, and every action re-checks
  membership (`FORBIDDEN_TERMINAL` otherwise).
- The UI terminal window subscribes to `terminal:{terminalId}` and receives
  `terminal_output` / `terminal_exit` broadcasts. `terminal.input` (keystrokes)
  and `terminal.read`/`terminal.status` operate on the same shared buffer.
- Sessions never expire: idle ones freeze and sleep (see above) and wake on use.

## Prompt semantics (waitFor)

Interactive prompts (`>>> `, `user@host:~$ `) **never end in a newline**, so
they never become complete buffer lines. `terminal-wait-for` matches them via
the pending partial line (virtual last line of the buffer). Patterns like
`"\\$ $"` or `">>>"` from the tool docs work against real shells.

## Testing

- **Agent acceptance smoke** (`scripts/smoke-terminal-agent.mts`, node/tsx,
  Docker): the real MCA process, bridge, terminal domain and a real terminal
  host drive a **real coding agent TUI** through the tools only. It
  needs a rewrite to start the program from the shell. The model behind it is a local
  fake Anthropic API
  (`scripts/smoke-terminal-fake-anthropic.mts`; `SMOKE_REAL_ANTHROPIC=1` +
  `ANTHROPIC_API_KEY` for the real one).
  `MONGODB_URI=mongodb://127.0.0.1:<throwaway>/?directConnection=true npx tsx scripts/smoke-terminal-agent.mts`
- Unit: `packages/backend/tests/unit/terminal-agent-wait.test.ts` (waits,
  announcements), `terminal-handlers.test.ts`, `mcas/mca.teros.terminal/test/lib.test.ts`
  (keys, screen text, command output).

- **Integration suite** (`packages/backend/tests/integration/terminal-mca.test.ts`,
  runs under bun): spawns the real MCA process against the TestServer bridge with
  scripted PTYs — full tool flow, UI coexistence (shared buffer), no auto-destroy, authz.
- **Sleep smoke** (`scripts/smoke-terminal-sleep.mts`, node/tsx, Docker): a
  shell and a coding agent session freeze (docker pause), hibernate (container
  removed) and wake through the tools: same cwd, old output shown; also a
  backend restart while frozen. It still opens its agent session with the
  removed `agent` parameter and needs the same rewrite.
- Unit: `packages/backend/tests/unit/terminal-sleep.test.ts` (lifecycle with a
  fake clock, wake in place, boot reload, resume command).
- **Real-PTY smoke** (`scripts/smoke-terminal-mca.mts`, runs under node/tsx):
  obsolete — it exercised the host-PTY path that no longer exists. Kept for
  reference; rewrite for container mode pending.

> **Why two?** bun + node-pty is unstable: host PTYs die at ~15–20 ms (fd
> lifecycle bug under bun; works fine under node). The suite masks this with
> scripted PTYs; the smoke validates the real thing under node.

## Known limitations

- `terminal-run` gives no exit code (only the output), and a command whose
  shell prompt doesn't end in one of `$ # % > ❯ ➜ λ »` is reported finished
  only after 15 s of quiet. `read -p "Name: "` waiting for input is reported
  as still running (correct) until that 15 s fallback.
- A program's one-time offer can appear on the first submit and take that
  Enter; the tools report `blocked` / `not-started` with the screen, the agent
  answers and resends.

- Processes don't survive a restart of the terminal-host container itself
  (Docker daemon restart, OOM): sessions end and the window drops them. Backend
  restarts, tab closes and idleness (sessions sleep) are survived.
- Waking from sleep restarts the shell: shell variables, background jobs and
  a running program (dev server, vim) are gone — the tools say what was not
  restarted, unless the session's opener left a wake line (the Claude Code
  runner does: its conversation comes back from the persistent volume).
- A silent long job (a build with no output for 15 min, nobody watching) is
  frozen with its machine; it continues where it was when the session wakes.

- `terminal-destroy` on an already-dead session is a silent no-op: the backend
  always answers `ok: true`, so the tool's `alreadyGone` branch is unreachable.
- `waitFor` matches line-by-line: a pattern spanning a line break needs two
  waits (or `terminal-read` + local regex).
