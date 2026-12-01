import { afterEach, describe, expect, it } from "bun:test"
import {
  checkMemory,
  checkVoice,
  enableMemory,
  enableVoice,
  follow,
  memoryPlan,
  overview,
  resetJobs,
  runMemory,
  runVoice,
  setupProgress,
  checkSetup,
} from "../../src/assist"

type Calls = Array<[string, Record<string, unknown>]>

function fake(answers: Record<string, (params: Record<string, unknown>, n: number) => unknown>) {
  const calls: Calls = []
  const counts: Record<string, number> = {}
  const call = async <T,>(action: string, params: Record<string, unknown> = {}): Promise<T> => {
    calls.push([action, params])
    const key = params.op ? `${action}:${params.op}` : action
    counts[key] = (counts[key] ?? 0) + 1
    const answer = answers[key]
    if (!answer) throw new Error(`unexpected ${key}`)
    return answer(params, counts[key]) as T
  }
  return { call, calls }
}

const memState = (over: Record<string, unknown> = {}) => ({
  configured: false,
  config: null,
  check: null,
  ollama: { state: "ready", baseUrl: "http://localhost:11434/v1", model: "nomic-embed-text", hasModel: false, models: [] },
  pull: null,
  accounts: [],
  defaults: { ollamaBaseUrl: "http://localhost:11434/v1", ollamaModel: "nomic-embed-text", ollamaPullCommand: "ollama pull nomic-embed-text" },
  ...over,
})

afterEach(() => resetJobs())

describe("Iria checks, read only", () => {
  it("memory: finds Ollama, reaches it and sees the model is missing", async () => {
    const { call } = fake({ "setup.memory-state": () => memState() })
    const out = await checkMemory(call)
    expect(out.steps).toEqual([
      { id: "ollama.found", state: "done" },
      { id: "ollama.reachable", state: "done", detail: "localhost:11434" },
      { id: "ollama.model", state: "failed", detail: "nomic-embed-text" },
    ])
    expect(out.next).toContain("download true")
  })

  it("memory: Ollama installed but not answering says what the person must do", async () => {
    const { call } = fake({
      "setup.memory-state": () =>
        memState({ ollama: { state: "unreachable", baseUrl: "http://host.docker.internal:11434/v1", model: "nomic-embed-text", hasModel: false, models: [] } }),
    })
    const out = await checkMemory(call)
    expect(out.steps.map((s) => [s.id, s.state, s.detail])).toEqual([
      ["ollama.found", "done", undefined],
      ["ollama.reachable", "failed", "host.docker.internal:11434"],
    ])
    expect(out.next).toContain("OLLAMA_HOST=0.0.0.0 ollama serve")
  })

  it("voice: compares the free disk and memory with Whisper small", async () => {
    const { call } = fake({
      "admin-community.local-service:status": () => ({
        offer: {
          host: { diskFreeBytes: 50e9, memoryAvailableBytes: 8e9 },
          variants: [{ id: "small", downloadBytes: 2.7e9, diskBytes: 2.7e9, memoryBytes: 0.38e9, recommended: true }],
        },
        status: { phase: "absent" },
        active: false,
      }),
      "admin-community.rows": () => ({ rows: [{ id: "voice.notes", state: "missing" }] }),
    })
    const out = await checkVoice(call)
    expect(out.steps).toEqual([
      { id: "voice.disk", state: "done" },
      { id: "voice.memory", state: "done" },
    ])
    expect(out.facts).toMatchObject({ variant: "small", download: "2.7 GB", memoryWhileRunning: "380 MB" })
  })

  it("overview: one line per area in the design's state words", async () => {
    const { call } = fake({
      "admin-community.rows": () => ({
        rows: [
          { id: "model.default", state: "ready", level: "required" },
          { id: "memory", state: "missing", level: "recommended" },
          { id: "voice.notes", state: "broken", level: "recommended" },
          { id: "email", state: "missing", level: "optional" },
        ],
      }),
    })
    const out = await overview(call)
    expect(out.steps).toEqual([
      { id: "overview.model", state: "done", detail: "working" },
      { id: "overview.memory", state: "pending", detail: "off" },
      { id: "overview.voice", state: "failed", detail: "broken" },
      { id: "overview.mail", state: "pending", detail: "off" },
    ])
  })
})

describe("Iria changes configuration only through confirmation-locked tools", () => {
  it("enable-memory and enable-voice always ask; checks never do", () => {
    expect(enableMemory.annotations).toMatchObject({ alwaysAsk: true, readOnlyHint: false })
    expect(enableVoice.annotations).toMatchObject({ alwaysAsk: true, readOnlyHint: false })
    expect(checkSetup.annotations).toMatchObject({ readOnlyHint: true })
    expect(setupProgress.annotations).toMatchObject({ readOnlyHint: true })
  })

  it("the plan skips the download when the model is already there", () => {
    expect(memoryPlan({ where: "local", download: false, model: "m" }).map((s) => s.id)).toEqual(["memory.test", "memory.active"])
    expect(memoryPlan({ where: "local", download: true, model: "m" }).map((s) => s.id)).toEqual([
      "memory.pull",
      "memory.test",
      "memory.active",
    ])
  })

  it("enable-memory local: pulls, follows the download, tests and activates", async () => {
    const { call, calls } = fake({
      "setup.memory-pull": () => ({ state: "running", model: "nomic-embed-text", completedBytes: 0, totalBytes: 10 }),
      "setup.memory-state": (_p, n) =>
        memState({ pull: { state: n < 2 ? "running" : "done", model: "nomic-embed-text", completedBytes: 10, totalBytes: 10 } }),
      "setup.memory-activate": () => ({ ok: true, message: "ok" }),
    })
    const out = await follow(runMemory(call, { where: "local", download: true, model: "nomic-embed-text" }), 20_000)
    expect(out.done).toBe(true)
    expect(out.ok).toBe(true)
    expect(out.steps.map((s) => [s.id, s.state])).toEqual([
      ["memory.pull", "done"],
      ["memory.test", "done"],
      ["memory.active", "done"],
    ])
    expect(calls.at(-1)).toEqual(["setup.memory-activate", { service: "ollama", model: "nomic-embed-text" }])
  })

  it("enable-memory: a failed test turns nothing on and says why", async () => {
    const { call } = fake({
      "setup.memory-activate": () => ({ ok: false, code: "qdrant", message: "Qdrant does not answer" }),
    })
    const out = await follow(runMemory(call, { where: "local", download: false, model: "nomic-embed-text" }))
    expect(out.ok).toBe(false)
    expect(out.steps).toEqual([
      { id: "memory.test", state: "failed", detail: "Qdrant does not answer" },
      { id: "memory.active", state: "pending" },
    ])
  })

  it("enable-voice: installs Whisper and waits until it is tested and active", async () => {
    const { call } = fake({
      "admin-community.local-service:install": () => ({
        status: { phase: "installing", steps: [{ id: "image", state: "running" }] },
        active: false,
      }),
      "admin-community.local-service:status": (_p, n) =>
        n < 2
          ? { status: { phase: "installing", steps: [{ id: "image", state: "done" }, { id: "files", state: "done" }, { id: "test", state: "running" }] }, active: false }
          : { status: { phase: "ready", steps: [] }, active: true },
    })
    const out = await follow(runVoice(call, "small", "2.7 GB"), 20_000)
    expect(out.ok).toBe(true)
    expect(out.steps).toEqual([
      { id: "voice.download", state: "done", detail: "small · 2.7 GB" },
      { id: "voice.test", state: "done" },
      { id: "voice.active", state: "done" },
    ])
  })
})
