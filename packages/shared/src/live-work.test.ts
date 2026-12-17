/** Spec: docs/specs/agent-apps/20261213_agent-app-live-work.md */
import { describe, expect, it } from "bun:test"
import { parseWorkLink, workLink } from "./live-work"

describe("AAWORK-REQ-5 — the links to a task and a decision", () => {
  it("are read back as they were written", () => {
    for (const kind of ["task", "decision"] as const) {
      const target = { kind, workspaceId: "work_1", id: "a b/ñ" }
      expect(parseWorkLink(workLink("https://teros.test/", target))).toEqual(target)
    }
  })

  it("are told from any other link", () => {
    for (const link of [
      "https://owning.pro/en/pricing",
      "https://teros.test/workspace/work_1",
      "https://teros.test/workspace/work_1/desktop/2?task=n1",
      "https://teros.test/other?task=n1",
      "not a link",
    ]) {
      expect(parseWorkLink(link)).toBeNull()
    }
  })
})
