import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { detectBlocked, detectMenu } from "../../src/services/terminal/agent-heuristics"

const screens = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "fixtures", "needs-you-screens.json"), "utf8"),
) as Array<{ n: number; lines: string[] }>

const lines = (n: number) => screens[n - 1].lines
const question = (n: number) => detectBlocked(lines(n)) ?? detectMenu(lines(n))

describe("the 34 screens of the 2026-11-16 Claude Code session, replayed", () => {
  it("[TOM-AC-31] Claude's reply ending in a question above its input box is not blocked", () => {
    for (const n of [22, 24, 26]) {
      expect(detectBlocked(lines(n)), `screen ${n}`).toBeNull()
      expect(question(n), `screen ${n}`).toBeNull()
    }
  })

  it("[TOM-AC-31] the trust dialogs, AskUserQuestion menus and the Bash permission prompt stay blocked", () => {
    for (const n of [2, 5, 7, 8, 9, 14, 18, 21, 23, 25, 27, 31, 34])
      expect(question(n), `screen ${n}`).not.toBeNull()
    expect(detectBlocked(lines(21))).toStartWith("Do you want to proceed?")
  })
})

describe("a question is read from the dialog area only, for any program", () => {
  const RULE = "─".repeat(60)

  it("[TOM-AC-31] a [Y/n] question with no rule on screen is blocked", () => {
    expect(
      detectBlocked([
        "root@x:/workspace# apt install build-essential",
        "The following NEW packages will be installed:",
        "  build-essential dpkg-dev g++",
        "Do you want to continue? [Y/n] ",
      ]),
    ).toStartWith("Do you want to continue? [Y/n]")
  })

  it("[TOM-AC-31] a question in the reply above the input box is not, a dialog under the last rule is", () => {
    const reply = ["● Two ways to go.", "", "  Do you want to proceed with A or B?", ""]
    expect(detectBlocked([...reply, RULE, "❯ ", RULE, "  ? for shortcuts"])).toBeNull()
    expect(
      detectBlocked([...reply, RULE, " Bash command", "   npm test", " Do you want to proceed?", " ❯ 1. Yes", "   2. No"]),
    ).toStartWith("Do you want to proceed?")
  })

  it("[TOM-AC-31] a dialog drawn in a box, or a question above a rule and a footer, is blocked", () => {
    const boxed: Record<string, string[]> = {
      "gemini-style box": ["✦ I will run cargo check.", "", "╭──────────────────────────────────────────────╮", "│ ?  Shell cargo check                          │", "│                                              │", "│ Allow execution of: 'cargo'?                 │", "│                                              │", "│ ● 1. Allow once                              │", "│   2. Allow always                            │", "│   3. No, suggest changes (esc)               │", "╰──────────────────────────────────────────────╯", "", "⠏ Waiting for user confirmation..."],
      "old claude box": ["╭────────────────────────────────────────╮", "│ Bash command                           │", "│   cargo check                          │", "│ Do you want to proceed?                │", "│ ❯ 1. Yes                               │", "│   2. No (esc)                          │", "╰────────────────────────────────────────╯"],
      "y/N then a rule footer": ["This will overwrite config.", "Do you want to continue? [y/N]", "────────────────────────────", " v1.2 · docs: example.org"],
      "table with rules above a y/N": ["┌──────┬─────┐", "│ pkg  │ ver │", "└──────┴─────┘", "Proceed? [y/N]"],
    }
    for (const [name, screen] of Object.entries(boxed))
      expect(detectMenu(screen) ?? detectBlocked(screen), name).not.toBeNull()
  })
})

describe("fresh Claude Code 2.1.322 dialogs captured at 80x24, replayed", () => {
  const fresh = JSON.parse(
    readFileSync(join(import.meta.dir, "..", "fixtures", "claude-code-dialogs-80x24.json"), "utf8"),
  ) as Array<{ name: string; lines: string[] }>
  const of = (name: string) => fresh.find((s) => s.name === name)!.lines

  it("[TOM-AC-31] the trust dialog, Edit and Write permissions with a long diff, /model and plan approval are blocked", () => {
    for (const name of ["trust", "edit-permission", "write-permission", "model-menu", "plan-approval"])
      expect(detectBlocked(of(name)) ?? detectMenu(of(name)), name).not.toBeNull()
    expect(detectBlocked(of("edit-permission"))).toStartWith("Do you want to make this edit to big.txt?")
    expect(detectBlocked(of("write-permission"))).toStartWith("Do you want to create notes.md?")
  })

  it("[TOM-AC-31] a reply ending in \"Do you want to proceed?\" above the idle input box is not blocked", () => {
    expect(detectBlocked(of("prose-question-idle"))).toBeNull()
    expect(detectMenu(of("prose-question-idle"))).toBeNull()
  })

  it("[TOM-AC-31] text typed in the input box is never a question, on one row or wrapped", () => {
    const typed = (box: string[]) => {
      const idle = of("prose-question-idle")
      const top = idle.findIndex((l) => /^❯/.test(l)) - 1
      return [...idle.slice(0, top + 1), ...box, ...idle.slice(top + 2)]
    }
    expect(detectBlocked(typed(["❯ fix it, do you want to proceed with option A? [y/n]"]))).toBeNull()
    expect(detectBlocked(typed(["❯ approve the plan? then run the tests and tell me if they pass, do you", "  want to proceed [y/n]"]))).toBeNull()
    const s22 = lines(22).map((l) => (/^❯/.test(l) ? "❯ fix it, do you want to proceed with option A? [y/n]" : l))
    expect(detectBlocked(s22)).toBeNull()
    expect(detectMenu(s22)).toBeNull()
  })
})
