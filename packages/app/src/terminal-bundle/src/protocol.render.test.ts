import { describe, expect, it } from "vitest"
import { terminalHtml } from "../../windows/TerminalWindow/terminalBundle"
import { DEFAULT_LABELS, paneStateForError } from "./protocol"

describe("paneStateForError", () => {
  it.each(["FORBIDDEN_TERMINAL", "FORBIDDEN_WORKSPACE", "FORBIDDEN_WORKSPACE_ROLE", "FORBIDDEN"])(
    "%s is no access",
    (code) => {
      expect(paneStateForError(code)).toBe("denied")
    },
  )

  it.each(["TERMINAL_WAKE_FAILED", "TERMINAL_HOST_UNAVAILABLE", "INTERNAL", ""])(
    "%s is a failure to retry, never 'no access'",
    (code) => {
      expect(paneStateForError(code)).toBe("failed")
    },
  )

  it("the built page styles the failed state like the other end states", () => {
    expect(terminalHtml).toContain("#state.failed span::before")
  })

  it("the failure text says what happened, doesn't talk about access, and claims no cause it can't know", () => {
    expect(DEFAULT_LABELS.failed).toContain("couldn't wake up")
    expect(DEFAULT_LABELS.failed).not.toMatch(/access/i)
    expect(DEFAULT_LABELS.failed).not.toMatch(/machine/i)
  })
})

describe("no view-only pane for watchers", () => {
  it("[TOM-AC-7] the page has no watcher state: no view-only or asleep refusal, and no words about spaces or watching", () => {
    expect(terminalHtml).not.toContain("TERMINAL_VIEW_ONLY")
    expect(terminalHtml).not.toContain("TERMINAL_ASLEEP")
    expect(Object.keys(DEFAULT_LABELS)).not.toContain("watchOnly")
    expect(Object.keys(DEFAULT_LABELS)).not.toContain("asleep")
    expect(JSON.stringify(DEFAULT_LABELS)).not.toMatch(/personal|shared|watch|view only/i)
  })

  it("[TW-AC-11] while an agent types the page says who types and offers the way out, and sends no keys", () => {
    expect(DEFAULT_LABELS.readOnly).toBe("{{name}} is typing")
    expect(terminalHtml).toContain("WHEEL_HELD")
  })
})
