const BLOCKED_PATTERNS: RegExp[] = [
  /\bpermission required\b/i,
  /\ballow (once|always)\b/i,
  /\bdo you want to (proceed|continue|make|create|run|allow|use|overwrite|install)\b/i,
  /❯\s*1\.\s*yes\b/i,
  /\(y\)es\/\(n\)o/i,
  /\[y\/n\]|\(y\/n\)|\[y\/N\]|\[Y\/n\]/,
  /\ballow (this )?command\b|\bapprove\b.*\?/i,
]

/** Box-drawing and decoration characters TUIs frame their prompts with. */
const DECORATION = /[┃│║╹╻▀▄█▌▐─━═╭╮╰╯┌┐└┘△▲▣◆●○■□←→↑↓]/g

function cleanLine(line: string): string {
  return line.replace(DECORATION, " ").replace(/\s+/g, " ").trim()
}

/** How many bottom rows are searched for a prompt. */
const BOTTOM_ROWS = 18

/**
 * A blocking prompt on screen → a short description of it (the matched row
 * and the next meaningful one, e.g. "Permission required · Edit hello.py"),
 * otherwise null.
 */
export function detectBlocked(lines: string[]): string | null {
  const bottom = lines.slice(-BOTTOM_ROWS)
  const raw = bottom.slice(inputBoxRow(bottom))
  return blockedIn(raw.slice(raw.map((l) => RULE.test(l)).lastIndexOf(true) + 1)) ?? blockedIn(raw)
}

function blockedIn(raw: string[]): string | null {
  const rows = raw.map(cleanLine)
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row || !BLOCKED_PATTERNS.some((p) => p.test(row))) continue
    const next = rows
      .slice(i + 1)
      .find((r) => r.length > 2 && !BLOCKED_PATTERNS.some((p) => p.test(r)))
    const message = next && next.length < 80 ? `${row} · ${next}` : row
    return message.slice(0, 160)
  }
  return null
}

const RULE = /─{3,}|━{3,}/

function inputBoxRow(rows: string[]): number {
  for (let k = rows.length - 1; k > 0; k--) {
    if (!/^\s*❯/.test(rows[k])) continue
    if (!RULE.test(rows[k - 1])) return 0
    const bottom = rows.findIndex((r, i) => i > k && RULE.test(r))
    return bottom === -1 ? rows.length : bottom
  }
  return 0
}

/**
 * A selection menu waiting for the person: the last "❯" row on screen is an
 * option, not the input box (which sits right under a horizontal rule), with
 * another option next to it. Claude Code's dialogs ("Make auto mode your
 * default permission mode?", the theme picker, trust checks) look like this,
 * and they fire no hook of their own. Returns "question (selected: option)".
 */
export function detectMenu(lines: string[]): string | null {
  const rows = lines.slice(-BOTTOM_ROWS)
  let i = -1
  for (let k = rows.length - 1; k >= 0; k--) {
    if (/^\s*❯/.test(rows[k])) {
      i = k
      break
    }
  }
  if (i === -1) return null
  const option = rows[i].replace(/^\s*❯\s*/, "").trim()
  if (!option) return null
  // The input box: a rule right above the prompt row.
  if (RULE.test(rows[i - 1] ?? "")) return null
  const isOption = (r: string | undefined) =>
    r !== undefined && /^\s{2,}\S/.test(r) && !RULE.test(r)
  if (!isOption(rows[i + 1]) && !isOption(rows[i - 1])) return null
  const question = rows
    .slice(0, i)
    .reverse()
    .map(cleanLine)
    .find((r) => /\?$/.test(r))
  const selected = `(selected: ${cleanLine(option)})`
  return (question ? `${question} ${selected}` : selected).slice(0, 160)
}

/** Output this recent means the agent is working. */
export const WORKING_WINDOW_MS = 3000
/** Output this soon after a person's keystroke is their own echo, not the agent working. */
export const ECHO_WINDOW_MS = 1500

export type HeuristicState = "working" | "blocked" | "done" | "idle"

const INPUT_ROW = /([?:>❯$#%»]|\[[yY]\/[nN]\]|\([yY]\/[nN]\))\s*$/

export function waitsForInput(lines: string[]): boolean {
  const last = [...lines].reverse().find((l) => l.trim() !== "") ?? ""
  return INPUT_ROW.test(cleanLine(last))
}

/** Next state from what is on screen and when output last came. */
export function nextHeuristicState(input: {
  now: number
  lastOutputAt: number
  lastHumanInputAt: number | null
  previous: HeuristicState | null
  blocked: string | null
  readsInput: boolean
}): HeuristicState {
  if (input.blocked) return "blocked"
  const recent = input.now - input.lastOutputAt < WORKING_WINDOW_MS
  const echo =
    input.lastHumanInputAt !== null &&
    input.lastOutputAt >= input.lastHumanInputAt &&
    input.lastOutputAt - input.lastHumanInputAt < ECHO_WINDOW_MS
  const settled: HeuristicState = input.readsInput ? "done" : "idle"
  if (input.previous === "blocked") return recent ? "working" : settled
  if (echo && recent) return input.previous ?? "idle"
  if (recent) return "working"
  if (input.previous === "working") return settled
  return input.previous ?? "idle"
}
