import { describe, expect, it } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readDevmodeState } from "../../src/services/devmode/state"

const SHA = "a".repeat(40)

function stateDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "devmode-state-"))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}

describe("readDevmodeState", () => {
  it("[DEVM-AC-6] reads the last version that started from the state folder", () => {
    const dir = stateDir({ "last-good": `${SHA}\n` })
    expect(readDevmodeState({ TEROS_DEVMODE: "1", DEVMODE_STATE_DIR: dir })).toEqual({
      enabled: true,
      lastGood: SHA,
      lastRollback: null,
    })
  })

  it("[DEVM-AC-8] reads the last way back with its failed branch", () => {
    const rollback = {
      at: "20261130T143613Z",
      failedBranch: "teros-failed/20261130T143613Z",
      restoredTo: SHA,
    }
    const dir = stateDir({ "last-rollback.json": JSON.stringify(rollback) })
    expect(readDevmodeState({ TEROS_DEVMODE: "1", DEVMODE_STATE_DIR: dir }).lastRollback).toEqual(
      rollback,
    )
  })

  it("reads a way back that could not save the failed change", () => {
    const dir = stateDir({
      "last-rollback.json": JSON.stringify({ at: "x", error: "could not save" }),
    })
    expect(readDevmodeState({ TEROS_DEVMODE: "1", DEVMODE_STATE_DIR: dir }).lastRollback).toEqual({
      at: "x",
      error: "could not save",
    })
  })

  it("is off with nothing recorded when Developer Mode is off, whatever the folder holds", () => {
    const dir = stateDir({ "last-good": SHA })
    expect(readDevmodeState({ DEVMODE_STATE_DIR: dir })).toEqual({
      enabled: false,
      lastGood: null,
      lastRollback: null,
    })
  })

  it("ignores a malformed commit and a malformed way-back file", () => {
    const dir = stateDir({ "last-good": "not-a-sha", "last-rollback.json": "{oops" })
    expect(readDevmodeState({ TEROS_DEVMODE: "1", DEVMODE_STATE_DIR: dir })).toEqual({
      enabled: true,
      lastGood: null,
      lastRollback: null,
    })
  })
})
