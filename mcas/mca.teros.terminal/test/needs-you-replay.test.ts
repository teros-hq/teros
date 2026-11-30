import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { humanStep } from "../src/lib"

const screens = JSON.parse(
  readFileSync(
    join(import.meta.dir, "..", "..", "..", "packages", "backend", "tests", "fixtures", "needs-you-screens.json"),
    "utf8",
  ),
) as Array<{ n: number; cols: number; lines: string[] }>

const stepOf = (n: number) => humanStep(screens[n - 1].lines, screens[n - 1].cols)

describe("a person's step, replayed on the 2026-11-16 Claude Code session", () => {
  it("[TOM-AC-31] links printed by an earlier command are no person's step", () => {
    expect(stepOf(1)).toBeNull()
  })

  it("[TOM-AC-31] a sign-in word in a file list far from a link cut by the wrap is no person's step", () => {
    expect(stepOf(23)).toBeNull()
  })

  it("[TOM-AC-31] no saved screen of that session is a person's step", () => {
    for (const s of screens) expect(humanStep(s.lines, s.cols), `screen ${s.n}`).toBeNull()
  })
})

describe("a real person's step still reaches the person", () => {
  it("[TOM-AC-31] gh auth login's device code after the command that asked for it", () => {
    const step = humanStep(
      [
        "root@x:/workspace# cat /etc/os-release",
        'HOME_URL="https://www.debian.org/"',
        "root@x:/workspace# gh auth login --web",
        "! First copy your one-time code: 9381-774A",
        "Open https://github.com/login/device in your browser",
      ],
      120,
    )
    expect(step?.codes).toEqual(["9381-774A"])
    expect(step?.links).toEqual(["https://github.com/login/device"])
  })

  it("[TOM-AC-31] a sign-in line with its link one row below", () => {
    const step = humanStep(
      ["root@x:/workspace# claude", "", "  Use the url below to sign in", "", "https://claude.com/cai/oauth/authorize?code=true", "", "  Paste code here if prompted >"],
      120,
    )
    expect(step?.links).toEqual(["https://claude.com/cai/oauth/authorize?code=true"])
  })

  it("[TOM-AC-31] a finished command back at the prompt is not a step any more", () => {
    expect(
      humanStep(["root@x:/workspace# npm login", "Log in on https://registry.npmjs.org/", "root@x:/workspace# "], 120),
    ).toBeNull()
  })
})

describe("fresh Claude Code dialogs captured at 80x24", () => {
  const fresh = JSON.parse(
    readFileSync(
      join(import.meta.dir, "..", "..", "..", "packages", "backend", "tests", "fixtures", "claude-code-dialogs-80x24.json"),
      "utf8",
    ),
  ) as Array<{ name: string; cols: number; lines: string[] }>
  it("[TOM-AC-31] none of them is a person's step", () => {
    for (const s of fresh) expect(humanStep(s.lines, s.cols), s.name).toBeNull()
  })
})
