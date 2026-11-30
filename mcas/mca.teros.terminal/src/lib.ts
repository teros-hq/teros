/**
 * mca.teros.terminal — backend bridge
 *
 * The terminal tools are a thin wrapper over the backend's PTY sessions
 * (PtyManager + terminal.* WsRouter actions in
 * packages/backend/src/handlers/domains/terminal). The backend does not expose
 * terminal.* actions over the MCA HTTP callback — the supported path for an
 * MCA is the admin_request bridge on the persistent WebSocket connection
 * (McaConnectionManager.handleAdminRequest → WsRouter.dispatch, with the app
 * owner's userId resolved for authz). The SDK's McaWebSocketClient.adminRequest()
 * implements the client side of that bridge.
 */

import { AsyncLocalStorage } from "node:async_hooks"
import { createWebSocketClient, type McaWebSocketClient } from "@teros/mca-sdk"

let wsClient: McaWebSocketClient | undefined
let wsConnected = false
let connecting: Promise<void> | undefined

export function isWsConnected(): boolean {
  return wsConnected
}

export function hasWsClient(): boolean {
  return wsClient !== undefined
}

/**
 * Create the WS client lazily — never at import time, so tools/list (e.g.
 * scripts/generate-mca-tools.ts, which runs without MCA_WS_URL) keeps working.
 * Throws when MCA_WS_URL is missing.
 */
export function getWsClient(): McaWebSocketClient {
  if (!wsClient) {
    wsClient = createWebSocketClient()
    wsClient.on("connected", () => {
      wsConnected = true
    })
    wsClient.on("disconnected", () => {
      wsConnected = false
    })
  }
  return wsClient
}

/** Connect (idempotent, concurrent-safe). adminRequest also tolerates a cold-start race. */
export async function connectWsClient(): Promise<void> {
  const client = getWsClient()
  if (wsConnected) return
  if (!connecting) {
    connecting = client
      .connect()
      .then(() => {
        wsConnected = true
      })
      .finally(() => {
        connecting = undefined
      })
  }
  await connecting
}

interface Acting {
  agentId?: string
  handedBack?: HandedBack
  handOver?: HumanStep & { terminalId: string }
}
const acting = new AsyncLocalStorage<Acting>()

export function noteHandOver(terminalId: string, step: HumanStep): void {
  const store = acting.getStore()
  if (store) store.handOver = { terminalId, ...step }
}

function withHandOver<R>(res: R, handOver: HumanStep & { terminalId: string }): R {
  const answer = res as Partial<ToolReply> | null
  if (!answer?.content) return res
  return { ...answer, structuredContent: { ...answer.structuredContent, handOver } } as R
}

export function noteHandedBack(result: unknown): void {
  const handedBack = (result as { handedBack?: HandedBack } | null)?.handedBack
  const store = acting.getStore()
  if (handedBack && store) store.handedBack = handedBack
}

type ToolReply = ReturnType<typeof reply>

export async function runTool<R>(agentId: string | undefined, fn: () => Promise<R> | R): Promise<R> {
  const store: Acting = { agentId }
  const ran = await acting.run(store, fn)
  const res = store.handOver ? withHandOver(ran, store.handOver) : ran
  const handedBack = store.handedBack
  const answer = res as Partial<ToolReply> | null
  const first = answer?.content?.[0]
  if (!handedBack || !answer?.content || first?.type !== "text") return res
  const note = controlNote({ handedBack })
  if (first.text.includes(note.trim())) return res
  return {
    ...answer,
    content: [{ ...first, text: note + first.text }, ...answer.content.slice(1)],
    structuredContent: { ...answer.structuredContent, handedBack },
  } as R
}

/**
 * Call a backend WsRouter action via the admin_request bridge.
 * Handler errors arrive as Error with `.code` set to the HandlerError code
 * (e.g. TERMINAL_NOT_FOUND, FORBIDDEN_TERMINAL, WAIT_TIMEOUT, WHEEL_HELD).
 */
export async function backendAction<T = unknown>(
  action: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000,
): Promise<T> {
  await connectWsClient()
  const agentId = acting.getStore()?.agentId
  const withAgent =
    agentId && action.startsWith("terminal.") && params.agentId === undefined
      ? { ...params, agentId }
      : params
  const result = await getWsClient().adminRequest<T>(action, withAgent, timeoutMs)
  noteHandedBack(result)
  return result
}

export interface Driver {
  kind: "agent" | "human" | "none"
  id?: string
  name?: string
  since: number
  note?: string | null
}

export interface HandedBack {
  by: { id: string; name: string }
  note: string | null
}

export const CONTROL_LABELS = {
  on: "Agent",
  off: "Agent off",
  allow: "Allow",
  keepOff: "Keep off",
}

export function controlButtons(): string {
  return `a notice and allow it by switching that session's "${CONTROL_LABELS.on}" on`
}

export function controlNote(r: { driver?: Driver | null; handedBack?: HandedBack | null }): string {
  if (r.handedBack) {
    const said = r.handedBack.note ? ` Their note: "${r.handedBack.note}".` : ""
    return `${r.handedBack.by.name} switched "${CONTROL_LABELS.on}" on again: you may type.${said} Look at the screen to see what they did before you go on.\n`
  }
  if (r.driver?.kind === "human") {
    return `${r.driver.name || "A person"} is typing in this session (since ${clock(r.driver.since)}): your keys are refused until they have typed nothing for 60 s. Ask for control with terminal-request-control (they get ${controlButtons()}), or wait: terminal-wait returns when control changes.\n`
  }
  return ""
}

export type ControlOutcome = "granted" | "approved" | "denied" | "pending" | "ended" | "busy"

export function controlRequestText(
  outcome: ControlOutcome,
  terminalId: string,
  opts: { by?: string | null } = {},
): string {
  const by = opts.by || "The person"
  switch (outcome) {
    case "granted":
      return `You have control of ${terminalId}: nobody was typing in it. Go on (terminal-prompt, terminal-run, terminal-write).`
    case "approved":
      return `${by} allowed it: you have control of ${terminalId}. Look at the screen, then go on (terminal-prompt, terminal-run, terminal-write).`
    case "denied":
      return `${by} kept it off. Don't type into ${terminalId}; tell them in chat what you need, or open your own session with terminal-create.`
    case "ended":
      return `Session ${terminalId} ended before anyone answered.`
    case "busy":
      return `${opts.by || "Another agent"} already asked for control of ${terminalId} and is waiting for the person's answer. Your request was not sent: wait (terminal-wait returns when control changes), or tell the person in chat what you need.`
    default:
      return `Your request is in their notices; they allow it by switching that session's "${CONTROL_LABELS.on}" on; nobody has answered yet. Call terminal-request-control again to keep waiting, or do something else meanwhile.`
  }
}

export function refusedWriteText(message: string): string {
  return `${message.trim()} Nothing was typed.`
}

export function noAccessText(terminalId: string): string {
  return (
    `You can't reach session ${terminalId}. A session a person opens is closed to agents ` +
    `while its switch reads "${CONTROL_LABELS.off}": ask the person to switch it to "${CONTROL_LABELS.on}" in ` +
    "that session's Terminal window (the switch in its toolbar), then call the tool again. Sessions of other " +
    "workspaces are never reachable. Nothing was read or typed."
  )
}

export function releaseControlText(r: {
  released: boolean
  terminalId: string
  driver?: Driver | null
}): string {
  if (r.released)
    return (
      `You let go of ${r.terminalId}: you are not typing in it any more. Tell the person, in their words: to type, they ` +
      `switch it to "${CONTROL_LABELS.off}" in that session's Terminal window; when they switch it back to "${CONTROL_LABELS.on}" ` +
      "you may type again. Don't type there again until they do, or until you ask with terminal-request-control."
    )
  const d = r.driver
  const who =
    d?.kind === "human" || d?.kind === "agent"
      ? `${d.name || (d.kind === "human" ? "A person" : "Another agent")} has control`
      : "nobody has control"
  return `You weren't the one typing in ${r.terminalId} (${who}); nothing changed.`
}

function clock(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16) + " UTC"
}

/** Generate a fresh terminal session id (the backend treats terminalIds as capabilities). */
export function newTerminalId(): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `term_${Date.now().toString(36)}_${rand}`
}

/** Named keys for terminal-send-key (xterm sequences, what a real keyboard sends). */
export const KEY_SEQUENCES: Record<string, string> = {
  enter: "\r",
  tab: "\t",
  "shift-tab": "\x1b[Z",
  escape: "\x1b",
  backspace: "\x7f",
  delete: "\x1b[3~",
  space: " ",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  pageup: "\x1b[5~",
  pagedown: "\x1b[6~",
  insert: "\x1b[2~",
  f1: "\x1bOP",
  f2: "\x1bOQ",
  f3: "\x1bOR",
  f4: "\x1bOS",
  f5: "\x1b[15~",
  f6: "\x1b[17~",
  f7: "\x1b[18~",
  f8: "\x1b[19~",
  f9: "\x1b[20~",
  f10: "\x1b[21~",
  f11: "\x1b[23~",
  f12: "\x1b[24~",
}

/** Spellings people and models use for the same key. */
const KEY_ALIASES: Record<string, string> = {
  return: "enter",
  esc: "escape",
  "page-up": "pageup",
  pgup: "pageup",
  "page-down": "pagedown",
  pgdn: "pagedown",
  del: "delete",
  bs: "backspace",
  "s-tab": "shift-tab",
  backtab: "shift-tab",
}

/** What terminal-send-key accepts, for descriptions and errors. */
export const KEY_HELP =
  "enter, tab, shift-tab, escape, backspace, delete, space, up, down, left, right, home, end, " +
  "pageup, pagedown, insert, f1–f12, ctrl-<letter> (ctrl-c, ctrl-d, ctrl-r…), alt-<key> " +
  "(alt-b, alt-enter…), or a single character"

/**
 * Resolve a key name to its byte sequence: named keys, ctrl-<letter>
 * (also "C-x", "^X"), alt-<key> (ESC prefix), single characters as
 * themselves. Unknown names are rejected: they would type garbage.
 */
export function resolveKey(key: string): string {
  if (key.length === 1) return key
  const k = key.trim().toLowerCase().replace(/\s+/g, "").replace(/\+/g, "-")
  const named = KEY_SEQUENCES[KEY_ALIASES[k] ?? k]
  if (named !== undefined) return named
  const ctrl = k.match(/^(?:ctrl-|control-|c-|\^)(.)$/)
  if (ctrl) {
    const c = ctrl[1]
    if (c >= "a" && c <= "z") return String.fromCharCode(c.charCodeAt(0) - 96)
    const special: Record<string, string> = {
      "@": "\x00",
      "[": "\x1b",
      "\\": "\x1c",
      "]": "\x1d",
      "^": "\x1e",
      _: "\x1f",
      " ": "\x00",
    }
    if (special[c]) return special[c]
  }
  const alt = key.trim().match(/^(?:alt|meta|m|option)[-+](.+)$/i)
  if (alt) return `\x1b${resolveKey(alt[1])}`
  throw new Error(`Unsupported key "${key}". Use: ${KEY_HELP}.`)
}

/** Printable rendering of a key sequence (\x03 for ctrl-c). */
export function showSequence(sequence: string): string {
  return Array.from(sequence)
    .map((ch) => {
      const code = ch.charCodeAt(0)
      return code >= 0x20 && code < 0x7f ? ch : `\\x${code.toString(16).padStart(2, "0")}`
    })
    .join("")
}

// ── Screen text for agents ──────────────────────────────────────────────────

export interface RenderedScreen {
  cols: number
  rows: number
  lines: string[]
  cursor: { x: number; y: number; visible: boolean }
  title: string
  command: string
  alternateScreen: boolean
}

/**
 * The screen as compact text: trailing blank rows dropped (but never the
 * cursor's row), runs of blank rows collapsed to one, trailing spaces gone.
 */
export function screenText(screen: Pick<RenderedScreen, "lines" | "cursor">): string {
  const lines = screen.lines.map((l) => l.replace(/\s+$/, ""))
  let last = lines.length - 1
  while (last > screen.cursor.y && last >= 0 && lines[last] === "") last--
  const out: string[] = []
  for (const line of lines.slice(0, last + 1)) {
    if (line === "" && out[out.length - 1] === "") continue
    out.push(line)
  }
  while (out.length && out[0] === "") out.shift()
  return out.join("\n")
}

/** Rows that differ from the previous screen, as "NN│text" (row numbers from 0). */
export function screenChanges(previous: string[] | undefined, current: string[]): string | null {
  if (!previous) return null
  const changed: string[] = []
  const n = Math.max(previous.length, current.length)
  for (let i = 0; i < n; i++) {
    const a = (previous[i] ?? "").replace(/\s+$/, "")
    const b = (current[i] ?? "").replace(/\s+$/, "")
    if (a !== b) changed.push(`${String(i).padStart(2, " ")}│${b}`)
  }
  return changed.join("\n")
}

export interface AgentStateInfo {
  state: string
  message?: string
}

export function programName(command: string | null | undefined): string {
  return command || "the program"
}

export function statusLine(s: {
  terminalId: string
  command?: string | null
  agentState?: AgentStateInfo | null
}): string {
  const parts = [s.terminalId]
  if (s.command) parts.push(`running ${s.command}`)
  if (s.agentState) {
    const msg = s.agentState.message ? ` (${s.agentState.message})` : ""
    parts.push(`${s.agentState.state}${msg}`)
  }
  return parts.join(" · ")
}

const TYPED_AT_PROMPT = /^(?:\S+@\S+:\S*[#$]|[#$]) /

export function screenLinks(lines: string[], cols: number): string[] {
  const joined: string[] = []
  let current = ""
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "")
    current += line
    if (line.length < cols) {
      joined.push(current)
      current = ""
    }
  }
  if (current) joined.push(current)
  const links: string[] = []
  for (const line of joined.filter((l) => !TYPED_AT_PROMPT.test(l)))
    for (const m of line.matchAll(/https?:\/\/[^\s<>"'`)]+/g))
      if (!links.includes(m[0])) links.push(m[0])
  return links
}

export interface HumanStep {
  kind: "outside" | "secret"
  prompt: string
  links: string[]
  codes: string[]
}

const SECRET_PROMPT =
  /\b(password|passphrase|contrase\u00f1a|token|api[ _-]?key|secret|paste (your |the )?code|enter (the |your )?code|verification code|otp)\b[^\n]*[:>]\s*$/i
const OUTSIDE_WORDS = /sign[ -]?in|log[ -]?in|login|authori[sz]e|browser|device|verify|oauth/i
const CODE = /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/

const OPEN_BARE_PAGE = /\bopen\s+((?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'`)]*[^\s<>"'`).,])/i

const KEY_PROMPT = /\b(press|hit)\s+(enter|return|any key)\b/i
const INPUT_PROMPT = /(\?|\(y\/n\)|\[y\/n\]|:|>)\s*$/i

function bottomRow(lines: string[]): string {
  return [...lines].reverse().map((l) => l.trim()).find((l) => l !== "") ?? ""
}

export function keyFirst(lines: string[]): string | null {
  const last = bottomRow(lines)
  return KEY_PROMPT.test(last) ? last : null
}

export function inputPrompt(lines: string[]): string | null {
  const last = bottomRow(lines)
  if (!last || TYPED_AT_PROMPT.test(`${last} `) || /[#$%]$/.test(last)) return null
  return KEY_PROMPT.test(last) || INPUT_PROMPT.test(last) ? last : null
}

export function keyFirstText(prompt: string, terminalId: string): string {
  return (
    `The program in ${terminalId} asks for a key ("${prompt}"): it is not waiting for the person yet, ` +
    "and nothing happens until the key is pressed. It needs nothing from the person: press it yourself " +
    `(terminal-send-key with terminalId "${terminalId}" and keys ["enter"]), then look at the screen ` +
    "again. Hand over only once the screen shows it waiting on the person (polling, a spinner, " +
    '"Waiting for…"), and give them the links and codes it shows then.'
  )
}

export function waitingForInputText(prompt: string, terminalId: string, secs: string): string {
  return (
    `Not done after ${secs}: the program in ${terminalId} is waiting for input, "${prompt}", and will ` +
    "not go on by itself. Next: answer it with terminal-send-key (e.g. keys [\"enter\"] for the default, " +
    "or the option you were told) or terminal-write. If it asks for a secret or a step outside the " +
    "terminal, that is the person's step: hand it over."
  )
}

export function humanStep(lines: string[], cols: number): HumanStep | null {
  const all = lines.map((l) => l.replace(/\s+$/, ""))
  const rows = all.slice(all.map((l) => TYPED_AT_PROMPT.test(`${l} `)).lastIndexOf(true) + 1)
  if (keyFirst(rows)) return null
  const links = screenLinks(rows, cols)
  if (!links.length)
    for (const row of rows.filter((l) => !TYPED_AT_PROMPT.test(l))) {
      const bare = OPEN_BARE_PAGE.exec(row)?.[1]
      if (bare && !links.includes(`https://${bare}`)) links.push(`https://${bare}`)
    }
  const codeLines = rows.filter((l) => /code|c\u00f3digo/i.test(l) && CODE.test(l))
  const codes = codeLines.map((l) => (l.match(CODE) as RegExpMatchArray)[1])
  const filled = rows.filter((l) => l.trim() !== "")
  const signIn = filled.some(
    (l, i) =>
      (/https?:\/\//.test(l) || OPEN_BARE_PAGE.test(l)) &&
      filled.slice(Math.max(0, i - 1), i + 2).some((r) => OUTSIDE_WORDS.test(r)),
  )
  if (codes.length || (links.length && signIn)) {
    const prompt =
      codeLines[0] ??
      rows.find((l) => OUTSIDE_WORDS.test(l) && !/https?:\/\//.test(l)) ??
      rows.find((l) => l.includes(links[0])) ??
      ""
    return { kind: "outside", prompt: prompt.trim(), links, codes }
  }
  const last = [...rows].reverse().find((l) => l.trim() !== "") ?? ""
  if (SECRET_PROMPT.test(last)) return { kind: "secret", prompt: last.trim(), links: [], codes: [] }
  return null
}

const reportedHandOvers = new Map<string, string>()

export function reportHandOver(
  terminalId: string,
  step: HumanStep | null,
  send: (terminalId: string, handOver: HumanStep | null) => void,
): void {
  const key = step ? JSON.stringify(step) : ""
  if ((reportedHandOvers.get(terminalId) ?? "") === key) return
  if (key) reportedHandOvers.set(terminalId, key)
  else reportedHandOvers.delete(terminalId)
  send(terminalId, step)
}

export function handOverText(step: HumanStep, terminalId: string): string {
  if (step.kind === "secret")
    return (
      `A person has to act here: ${terminalId} asks "${step.prompt}". Tell the user to type it into the ` +
      "Terminal window themselves (Open under your tool call, or their notices, opens it; the step is in " +
      "their notices too). Never ask for it, receive it " +
      "or type it. Then wait for them (terminal-wait) and go on. " +
      PROMISE_ONLY
    )
  const links = step.links.map((l) => `<${l}>`).join(" ")
  const codes = step.codes.map((c) => `\`${c}\``).join(" ")
  return (
    `A person has to act here, outside the terminal (${terminalId}: "${step.prompt}"). Tell the user ` +
    "exactly what to do, in their language: " +
    (links ? `open ${links} (give it as a clickable link)` : "open the page the screen names") +
    (codes ? `, enter the code ${codes} (as copyable text)` : "") +
    ", and if the program then asks for a code, paste it into the Terminal window themselves (Open " +
    "under your tool call, or their notices, opens it; the step is in their notices too). Do not " +
    "cancel the program; wait for them, then go on. You " +
    "never ask for, receive or type a code, a password or a key. " +
    PROMISE_ONLY
  )
}

const PROMISE_ONLY =
  "Promise only what the screen shows: say what they must do and that you will check, not what " +
  "the program will do afterwards. When they say they are done, look at the screen (terminal-wait " +
  "until=\"quiet\" or terminal-screen) and tell them what it shows; before you say it worked, " +
  "confirm it with the program itself (its status command, e.g. `gh auth status`) and quote what it says."

export function closedSessionLine(s: { terminalId: string; title?: string }): string {
  return (
    `- ${s.terminalId}  "${s.title || "Shell"}" · opened by a person · "${CONTROL_LABELS.off}": closed to you. ` +
    `If the user asks you to use it, call terminal-request-control on it (they get ${controlButtons()}), ` +
    `or ask them to switch it to "${CONTROL_LABELS.on}".`
  )
}

export function destroyRefusal(
  terminalId: string,
  openedInChannel: string | undefined,
  channelId: string | undefined,
  confirmed: boolean,
): string | null {
  if (confirmed) return null
  if (openedInChannel !== undefined && openedInChannel === channelId) return null
  return (
    `Ask the user first: you did not open ${terminalId} in this conversation, and ending it stops whatever ` +
    "runs in it for everybody. Only if they say yes, call terminal-destroy again with confirmed=true. " +
    "Nothing was closed."
  )
}

export interface ListedSession {
  terminalId: string
  title?: string
  kind?: string
  command?: string | null
  agentState?: AgentStateInfo | null
  createdBy?: string
  openedBy?: "person" | "agent"
  agentControl?: boolean
  driver?: Driver | null
  conflict?: unknown
  watchers?: Array<{ id: string; kind: "human" | "agent"; name: string }>
  lifecycle?: string | null
  sleptAt?: string | null
}

export function sessionLabel(s: { title?: string; command?: string | null; kind?: string }): string {
  if (s.title) return s.title
  if (s.command && s.command !== "bash") return s.command
  return s.kind === "agent" ? "Agent shell" : "Shell"
}

export function sessionLine(s: ListedSession, now = Date.now()): string {
  const parts = [`${s.terminalId}  "${sessionLabel(s)}"`]
  if (s.command) parts.push(s.command)
  if (s.agentState)
    parts.push(`agent ${s.agentState.state}${s.agentState.message ? ` (${s.agentState.message})` : ""}`)
  const byAgent = s.openedBy
    ? s.openedBy === "agent"
    : String(s.createdBy ?? "").startsWith("agent:")
  parts.push(`opened by ${byAgent ? "an agent" : "a person"}`)
  if (s.agentControl !== undefined)
    parts.push(s.agentControl ? `"${CONTROL_LABELS.on}" on` : `"${CONTROL_LABELS.off}"`)
  if (s.driver?.kind === "human") parts.push(`${s.driver.name || "a person"} is typing`)
  else if (s.driver?.kind === "agent") parts.push(`${s.driver.name || "an agent"} types`)
  if (s.conflict) parts.push("two people are typing at once")
  const people = (s.watchers ?? []).filter((w) => w.kind === "human").map((w) => w.name)
  if (people.length) parts.push(`watched by ${people.join(", ")}`)
  const sleep = lifecycleLabel(s, now)
  if (sleep) parts.push(sleep)
  return `- ${parts.join(" · ")}`
}

/** Wrap a text answer for the LLM plus the same data for scripts. */
export function reply(text: string, data: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], structuredContent: data }
}

// ── Sleep: sessions freeze and sleep when idle, and wake on use ─────────────

/** A session woken from sleep: what came back (backend SessionInfo.resumed). */
export interface ResumeInfo {
  agent: string | null
  notRestored: string | null
  message: string
  cwd?: string
  sameDir?: boolean
}

/** The sentence a tool's answer starts with when it had to wake the session ("" when it was awake). */
export function wokeNote(woke: string | null | undefined, resumed?: ResumeInfo | null): string {
  if (woke === "frozen") return "The session was frozen (idle); it was woken first. "
  if (woke !== "sleeping") return ""
  const what = resumed?.message ?? "Resumed after sleep."
  const where =
    resumed?.sameDir === false
      ? `a fresh machine, back in ${resumed.cwd || "/workspace"}: its old directory was not kept`
      : `a fresh machine in the same directory${resumed?.cwd ? ` (${resumed.cwd})` : ""}`
  return (
    `The session was asleep; it was woken first (${where}; its old ` +
    `output is printed above the "resumed after sleep" line). ${what} `
  )
}

/** How terminal-list describes a frozen or sleeping session ("" for an awake one). */
export function lifecycleLabel(
  s: { lifecycle?: string | null; sleptAt?: string | null },
  now = Date.now(),
): string {
  if (s.lifecycle === "frozen") return "frozen (idle; wakes when used)"
  if (s.lifecycle !== "sleeping") return ""
  const since = s.sleptAt ? Date.parse(s.sleptAt) : Number.NaN
  if (!Number.isFinite(since)) return "asleep (wakes when used)"
  const mins = Math.max(1, Math.round((now - since) / 60_000))
  const ago =
    mins < 120
      ? `${mins} min`
      : mins < 2880
        ? `${Math.round(mins / 60)} h`
        : `${Math.round(mins / 1440)} days`
  return `asleep for ${ago} (wakes when used)`
}

// ── Shell command output ────────────────────────────────────────────────────

const NOT_FOUND = /(?:^|\n)(?:[^\n]*?: )?([A-Za-z0-9_.+-]+): (?:command not found|not found)\s*(?:\n|$)/

export function quietTurnText(who: string, secs: string): string {
  return (
    `${who} stopped and waits for input (after ${secs}): read what the screen below asks and ` +
    "answer it (terminal-send-key, terminal-write, or terminal-prompt for a new message to an " +
    'interactive program such as a coding agent CLI; text="/exit" or ctrl-c to leave it).'
  )
}

export function missingProgramHint(output: string): string {
  const name = NOT_FOUND.exec(output)?.[1]
  if (!name) return ""
  if (name === "sudo")
    return (
      "\nThis machine runs as root and has no sudo: run the command again without sudo (for an " +
      "install script, run its steps without sudo)."
    )
  return (
    `\n\`${name}\` is not installed. If the user named it to do the work, find its package with ` +
    `the package manager's search (\`npm search ${name}\`, \`apt-cache search ${name}\`, ` +
    `\`pip index versions ${name}\`), install it and run it; never do its work yourself instead. ` +
    "If you cannot find or run it, say so and ask the user."
  )
}

const SHELL_COMMANDS = new Set(["", "bash", "sh", "zsh", "fish", "dash", "-bash", "login"])

export function isProgramCommand(command: string | null | undefined): boolean {
  return !!command && !SHELL_COMMANDS.has(command)
}

/** A shell prompt line (bash's `user@host:dir# `, `$ `, zsh's `% `). */
const PROMPT_LINE = /[$#%>❯]\s*$/

const MAX_RUN_OUTPUT_LINES = 300

/**
 * A command's own output out of the log: drop the echoed command line(s) at
 * the top and the shell prompt it ended on; keep at most the last
 * MAX_RUN_OUTPUT_LINES lines.
 */
export function commandOutput(output: string, command: string): { text: string; dropped: number } {
  const lines = renderCarriageReturns(output).split("\n")
  const first = command.split("\n")[0].trim()
  const echo = lines.findIndex((l) => first && l.includes(first))
  let body = echo === -1 || echo > 2 ? lines : lines.slice(echo + echoedLines(lines, echo, command))
  // Trailing prompt and blank lines.
  while (
    body.length &&
    (body[body.length - 1].trim() === "" || PROMPT_LINE.test(body[body.length - 1]))
  )
    body = body.slice(0, -1)
  const dropped = Math.max(0, body.length - MAX_RUN_OUTPUT_LINES)
  const kept = dropped ? body.slice(-MAX_RUN_OUTPUT_LINES) : body
  return {
    text: (dropped ? `[${dropped} earlier lines not shown]\n` : "") + kept.join("\n"),
    dropped,
  }
}

function echoedLines(lines: string[], echo: number, command: string): number {
  const own = command.split("\n")
  const last = own[own.length - 1].trim()
  if (own.length < 2 || !last) return own.length
  let end = echo + own.length - 1
  for (let i = end + 1; i < Math.min(lines.length, echo + 2 * own.length); i++)
    if (lines[i].trim() === last) end = i
  return end - echo + 1
}

/**
 * What a terminal shows for lines with bare carriage returns: each "\r"
 * returns to column 0 and what follows overwrites (progress bars, spinners,
 * bash's "\r" after its paste-mode switch). The log keeps them raw.
 */
export function renderCarriageReturns(text: string): string {
  if (!text.includes("\r")) return text
  return text
    .split("\n")
    .map((line) => {
      if (!line.includes("\r")) return line
      const cells: string[] = []
      for (const part of line.split("\r")) {
        const chars = Array.from(part)
        for (let i = 0; i < chars.length; i++) cells[i] = chars[i]
      }
      return cells.join("")
    })
    .join("\n")
}

// ── Telling the agent's own words from a question on screen ────────────────

const norm = (t: string) => t.replace(/[❯›>]/g, " ").replace(/\s+/g, " ").trim().toLowerCase()

/**
 * A "question" found on screen that is only the prompt the agent typed (its
 * echo in the input box or the transcript: "Do you want to proceed with the
 * refactor?") is not the coding agent asking anything. True when every part
 * of the detected question ("hook words — screen question (selected: …)")
 * appears in the text that was sent.
 */
export function isOwnText(question: string, sent: string): boolean {
  const haystack = norm(sent)
  const parts = question
    .split(/ — | · |\(selected: |\)$/)
    .map(norm)
    .filter((p) => p.length >= 4)
  return parts.length > 0 && parts.every((p) => haystack.includes(p))
}
