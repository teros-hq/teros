import { fireEvent, render } from "@testing-library/react"
import type { TFunction } from "i18next"
import type { ReactElement } from "react"
import { TamaguiProvider } from "tamagui"
import { describe, expect, it, vi } from "vitest"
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

import { createFailureOf, createFailureReason, emptyViewOf } from "./createFailure"
import { TerminalCreateFailed } from "./TerminalCreateFailed"

const FILLED = "rgb(111, 39, 255)"
const PLAIN = "rgba(0, 0, 0, 0)"

const ui = (screen: ReactElement) =>
  render(
    <TamaguiProvider config={config} defaultTheme="dark">
      {screen}
    </TamaguiProvider>,
  )

const failed = (code: string) =>
  ui(
    <TerminalCreateFailed
      failure={{ terminalId: "t1", code }}
      onRetry={() => {}}
      onSessions={() => {}}
    />,
  )

const t = ((key: string, o?: Record<string, string>) =>
  (o?.defaultValue ?? key).replace(
    /\{\{(\w+)\}\}/g,
    (_m, k: string) => o?.[k] ?? "",
  )) as unknown as TFunction

const coded = (code: string, message: string) => Object.assign(new Error(message), { code })

describe("a terminal that could not be created", () => {
  it("[TW-AC-26] a refused create is a failure of this window's session, with the backend's code", () => {
    expect(createFailureOf("t1", coded("APP_NOT_FOUND", "nope"))).toEqual({
      terminalId: "t1",
      code: "APP_NOT_FOUND",
    })
    expect(createFailureOf("t1", new Error("Request timeout after 120000ms")).code).toBe("TIMEOUT")
    expect(createFailureOf("t1", "boom").code).toBe("UNKNOWN")
  })

  it("[TW-AC-26] the window shows the failure, and 'not here' only when nothing failed", () => {
    const failure = { terminalId: "t1", code: "UNKNOWN" }
    expect(emptyViewOf({ terminalId: "t1", opening: false, failure })).toBe("create-failed")
    expect(emptyViewOf({ terminalId: "t1", opening: true, failure })).toBe("create-failed")
    expect(emptyViewOf({ terminalId: "t1", opening: false, failure: null })).toBe("gone")
    expect(emptyViewOf({ terminalId: "t1", opening: true, failure: null })).toBe("opening")
    expect(emptyViewOf({ terminalId: "t2", opening: true, failure })).toBe("opening")
    expect(emptyViewOf({ terminalId: "t2", opening: false, failure })).toBe("gone")
  })

  it("[TW-AC-26] every failure is said in one short plain sentence, never the backend's text", () => {
    for (const code of ["TIMEOUT", "FORBIDDEN_WORKSPACE_ROLE", "APP_NOT_FOUND", "UNKNOWN", "X"]) {
      const words = createFailureReason({ code }, t)
      expect(words.length).toBeGreaterThan(10)
      expect(words.length).toBeLessThan(100)
      expect(words).not.toMatch(/machine|MCA|appId|_/)
    }
    expect(createFailureReason({ code: "TIMEOUT" }, t)).toMatch(/too long/)
    expect(createFailureReason({ code: "FORBIDDEN_WORKSPACE_ROLE" }, t)).toMatch(/write access/)
  })

  it("[TW-AC-26] the failed window says it did not open and offers to try again or pick a session", () => {
    const onRetry = vi.fn()
    const onSessions = vi.fn()
    const view = render(
      <TamaguiProvider config={config} defaultTheme="dark">
        <TerminalCreateFailed
          failure={{ terminalId: "t1", code: "TIMEOUT" }}
          onRetry={onRetry}
          onSessions={onSessions}
        />
      </TamaguiProvider>,
    )
    expect(view.queryByText("This terminal did not open")).not.toBeNull()
    expect(view.queryByText("It took too long to start. Try again.")).not.toBeNull()
    expect(view.queryByText("This session is not here")).toBeNull()
    fireEvent.click(view.getByTestId("terminal-failed-retry"))
    fireEvent.click(view.getByTestId("terminal-failed-sessions"))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onSessions).toHaveBeenCalledTimes(1)
  })
})

describe("a create that failed speaks of no space", () => {
  it("[TOM-AC-9] each known refusal has its own plain sentence, and none speaks of spaces or a personal Bash app", () => {
    const known = ["TIMEOUT", "FORBIDDEN_WORKSPACE_ROLE", "UNKNOWN"]
    const said = known.map((code) => createFailureReason({ code }, t))
    expect(new Set(said).size).toBe(known.length)
    for (const code of [...known, "FORBIDDEN_WORKSPACE", "PERSONAL_APP", "FORBIDDEN_APP", "X"])
      expect(createFailureReason({ code }, t)).not.toMatch(/personal|shared|\bspaces?\b|member's/i)
  })

  it("[TOM-AC-9] the failed window offers to try again, first, or pick another session, and nothing about spaces", () => {
    const view = failed("PERSONAL_APP")
    const text = view.getByTestId("terminal-create-failed").textContent ?? ""
    expect(text).not.toMatch(/personal|shared|My Apps|ask the member/i)
    expect(view.queryByTestId("terminal-failed-personal")).toBeNull()
    expect(view.queryByTestId("terminal-failed-fix")).toBeNull()
    expect(view.getByTestId("terminal-failed-retry").style.backgroundColor).toBe(FILLED)
    expect(view.getByTestId("terminal-failed-sessions").style.backgroundColor).toBe(PLAIN)
  })
})
