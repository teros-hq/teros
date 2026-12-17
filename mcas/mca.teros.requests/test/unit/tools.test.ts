/** The tools of Requests: what the agent reads, and that they only forward. */
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { TOOLS } from "../../src/tools"

const { tools } = JSON.parse(readFileSync(resolve(import.meta.dir, "../../tools.json"), "utf8"))
const requestApp = TOOLS.find((t) => t.name === "request-app")?.tool

describe("Requests", () => {
  it("[PREQ-AC-1] tools.json, which agents read, says what the source says", () => {
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual(
      TOOLS.map((t) => t.name).sort(),
    )
    for (const { name, tool } of TOOLS) {
      const json = tools.find((t: { name: string }) => t.name === name)
      expect(json.description).toBe(tool.description)
      expect(json.inputSchema).toEqual(tool.parameters)
    }
  })

  it("[PREQ-AC-1] no tool asks for permission", () => {
    for (const { annotations } of tools)
      expect(annotations.readOnlyHint === true || annotations.safeWriteHint === true).toBe(true)
  })

  it("[PREQ-AC-2] forwards what it is asked, and says the backend's reason when it is refused", async () => {
    const calls: unknown[] = []
    const context = (answer: () => unknown) =>
      ({
        backend: {
          invokeAction: async (path: string, body: unknown) => {
            calls.push([path, body])
            return answer()
          },
        },
      }) as any
    const args = { app: "Gmail", reason: "To write to customers." }
    expect(await requestApp?.handler(args, context(() => ({ status: "requested" })))).toEqual({
      status: "requested",
    })
    expect(calls).toEqual([["requests/request-app", args]])
    const refused = context(() => {
      throw Object.assign(new Error("400"), { response: { error: '"google" fits several apps.' } })
    })
    expect(async () => requestApp?.handler(args, refused)).toThrow("fits several apps")
  })
})
