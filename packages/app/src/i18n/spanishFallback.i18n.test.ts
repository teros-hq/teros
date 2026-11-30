import { describe, expect, it } from "bun:test"
import enUS from "./locales/en-US.json"
import esES from "./locales/es-ES.json"

const KEYS: Array<[string[], string]> = [
  [["workspaces", "current"], "Current"],
  [["fileBrowser", "summary"], "{{folders}} folders · {{files}} files"],
  [["board", "taskDetail", "moveToTodo"], "Move to To Do"],
  [["apps", "auth", "optional"], "optional"],
  [["apps", "auth", "required"], "required"],
]

const read = (root: unknown, path: string[]) =>
  path.reduce<unknown>((cur, key) => (cur as Record<string, unknown> | undefined)?.[key], root)

describe("labels that used to fall back to a Spanish default for English people", () => {
  it("are English in en-US and still present in es-ES", () => {
    for (const [path, english] of KEYS) {
      expect(read(enUS, path)).toBe(english)
      expect(typeof read(esES, path)).toBe("string")
    }
  })
})
