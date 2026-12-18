import { fireEvent, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import type { ToolCall } from "../chat/bubbles/types"
import { RunCodeCard } from "./RunCodeCard"

const call = (tool: string, status: "completed" | "failed" | "running" = "completed") => ({
  app: "hubspot",
  appId: "app_1",
  mcaId: "mca.hubspot",
  tool,
  status,
})
const card = (more: Partial<ToolCall>): ToolCall => ({
  toolCallId: "tc_1",
  toolName: "run-code",
  input: { purpose: "Contactos con empresa y sin correos", code: "return 2" },
  status: "running",
  ...more,
})
const body = () => document.body.textContent ?? ""

describe("[RUNC-AC-9] the card of a program", () => {
  it("says what it looks for and counts its calls while it runs", () => {
    renderWithTamagui(
      <RunCodeCard
        tool={card({
          structuredContent: {
            kind: "run-code",
            calls: [call("list-contacts"), call("list-contacts", "running")],
            log: [],
          },
        })}
      />,
    )
    expect(body()).toContain("Contactos con empresa y sin correos")
    expect(body()).toContain("2 calls")
    expect(body()).not.toContain("return 2")
  })

  it("opened, has what it read, the result, the notes and the program", () => {
    renderWithTamagui(
      <RunCodeCard
        tool={card({
          status: "completed",
          output: JSON.stringify({ result: { found: 41 }, log: ["page 1"], calls: {} }),
          structuredContent: {
            kind: "run-code",
            calls: [call("list-contacts"), call("list-contacts", "failed"), call("get-owner")],
            log: ["page 1"],
          },
        })}
      />,
    )
    fireEvent.click(screen.getByRole("button"))
    for (const text of [
      "list-contacts",
      "2 times",
      "1 failed",
      "get-owner",
      "41",
      "page 1",
      "return 2",
    ]) {
      expect(body()).toContain(text)
    }
  })

  it("a failed run after a reload still has its error and its counts", () => {
    renderWithTamagui(
      <RunCodeCard
        tool={card({
          status: "failed",
          error:
            'Error: TypeError: not a function (line 3)\n{"log":["so far"],"calls":{"hubspot.list-contacts":7}}',
        })}
      />,
    )
    fireEvent.click(screen.getByRole("button"))
    for (const text of ["TypeError: not a function (line 3)", "7 times", "so far"])
      expect(body()).toContain(text)
  })
})
