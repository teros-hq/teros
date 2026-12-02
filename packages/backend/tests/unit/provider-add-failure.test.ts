import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { spawnSync } from "node:child_process"
import { LLMClientFactory } from "@teros/core"
import { isCloudEdition } from "@teros/shared"
import { InMemoryDb } from "./_in-memory-db"
import { ProviderService } from "../../src/services/provider-service"
import { instanceEdition, NO_MODEL_FOR_ADMIN } from "../../src/services/instance-providers"
import { normalizeError } from "@teros/shared"
import { secrets as secretsManager } from "../../src/secrets/secrets-manager"
import { register as registerProviderDomain } from "../../src/handlers/domains/provider"
import { addDeadline } from "../../src/handlers/domains/provider/add"
import { catalogFeedsProvider, catalogOrphanModelIds, MODEL_DEFINITIONS } from "../../src/scripts/sync-models"

const ADMIN = "user_admin"
const cloud = isCloudEdition()

let server: ReturnType<typeof Bun.serve>
let base = ""
let closedPort = 0

function stubResponse(req: Request): Response | Promise<Response> {
  const url = new URL(req.url)
  const [, mode, ...rest] = url.pathname.split("/")
  const path = "/" + rest.join("/")
  if (mode === "slow") return new Promise((r) => setTimeout(() => r(Response.json({ models: [] })), 2500))
  if (mode === "err") return Response.json({ error: "model server crashed" }, { status: 500 })
  if (mode === "auth" && req.headers.get("authorization") !== "Bearer right-key") {
    return Response.json({ error: { message: "invalid api key" } }, { status: 401 })
  }
  if (path.startsWith("/api/tags")) {
    return Response.json({
      models: mode === "nomodels" ? [] : [{ name: "qwen3:0.6b", model: "qwen3:0.6b", details: { family: "qwen3" } }],
    })
  }
  if (path.startsWith("/api/show")) return Response.json({ capabilities: ["completion", "tools"] })
  if (path.endsWith("/models")) {
    return Response.json({ object: "list", data: mode === "nomodels" ? [] : [{ id: "qwen3-chat", object: "model" }] })
  }
  return Response.json({ error: "not found" }, { status: 404 })
}

beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: stubResponse })
  base = `http://127.0.0.1:${server.port}`
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })
  closedPort = probe.port
  probe.stop(true)
})

afterAll(() => {
  server.stop(true)
})

const ctx = (userId: string) => ({ userId, sessionId: "s", connectionId: "c" }) as any

function setup() {
  const db = new InMemoryDb()
  db.seed("users", [{ userId: ADMIN, role: "admin", status: "active", profile: { email: "a@x" }, createdAt: new Date("2026-01-01") }])
  const service = new ProviderService(db as any)
  const handlers: Record<string, (c: any, d?: any) => Promise<any>> = {}
  registerProviderDomain({ register: (a: string, h: any) => (handlers[a] = h) } as any, { db: db as any, providerService: service })
  const add = (data: Record<string, unknown>) => handlers["provider.add"](ctx(ADMIN), data)
  const records = () => db.collection("user_providers").find({}).toArray()
  return { db, service, add, records, handlers }
}

const ollama = (baseUrl: string) => ({ providerType: "ollama", displayName: "Qwen", config: { baseUrl } })
const custom = (baseUrl: string, apiKey?: string) => ({
  providerType: "openai-compatible",
  displayName: "Custom (OpenAI-compatible)",
  config: { baseUrl },
  ...(apiKey ? { auth: { apiKey } } : {}),
})

const failure = async (p: Promise<any>) => {
  const err: any = await p.then(
    () => null,
    (e) => e,
  )
  return err ? { code: err.code, message: String(err.message), err } : null
}

const realIsCloud = instanceEdition.isCloud
const realDeadline = addDeadline.ms
let spies: Array<ReturnType<typeof spyOn>> = []

beforeEach(() => {
  const realSystem = secretsManager.system.bind(secretsManager)
  spies = [
    spyOn(console, "log").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(console, "error").mockImplementation(() => {}),
    spyOn(secretsManager, "system").mockImplementation(((name: string) =>
      name === "encryption" ? { masterKey: "11".repeat(32) } : realSystem(name)) as any),
    spyOn(LLMClientFactory, "create").mockImplementation((async (config: any) => ({
      getProviderInfo: () => ({ name: config.provider }),
      streamMessage: async (opts: any) => opts.callbacks?.onText?.("hello"),
    })) as any),
  ]
})

afterEach(() => {
  instanceEdition.isCloud = realIsCloud
  addDeadline.ms = realDeadline
  for (const s of spies) s.mockRestore()
})

describe.if(cloud && !process.env.PROVIDER_ADD_FAILURE_INNER)("self-hosted build of this file", () => {
  it("passes with TEROS_EDITION=self-hosted", () => {
    const run = spawnSync(process.execPath, ["test", import.meta.path], {
      env: { ...process.env, TEROS_EDITION: "self-hosted", PROVIDER_ADD_FAILURE_INNER: "1" },
      encoding: "utf8",
      timeout: 120_000,
    })
    const out = `${run.stdout}\n${run.stderr}`
    expect(out).toMatch(/\b([1-9][0-9]) pass\b/)
    expect(out).toContain(" 0 fail")
    expect(run.status).toBe(0)
  }, 130_000)
})

describe.if(!cloud)("self-hosted: a try reported as failed leaves nothing saved", () => {
  beforeEach(() => {
    addDeadline.ms = 1000
  })

  const cases: Array<[string, () => Record<string, unknown>, () => string]> = [
    ["Ollama, nothing listens", () => ollama(`http://127.0.0.1:${closedPort}`), () => `http://127.0.0.1:${closedPort}`],
    ["Ollama, answers with no models", () => ollama(`${base}/nomodels`), () => "No models"],
    ["Ollama, answers with an error", () => ollama(`${base}/err`), () => "HTTP 500"],
    ["Ollama, refuses (wrong credentials)", () => ollama(`${base}/auth`), () => "HTTP 401"],
    ["Ollama, slow", () => ollama(`${base}/slow`), () => `${base}/slow did not answer within 1 seconds`],
    ["Custom, nothing listens", () => custom(`http://127.0.0.1:${closedPort}/v1`), () => `http://127.0.0.1:${closedPort}/v1`],
    ["Custom, answers with no models", () => custom(`${base}/nomodels/v1`), () => "returned no entries"],
    ["Custom, answers with an error", () => custom(`${base}/err/v1`), () => "HTTP 500"],
    ["Custom, wrong key", () => custom(`${base}/auth/v1`, "wrong-key"), () => "HTTP 401"],
    ["Custom, slow", () => custom(`${base}/slow/v1`), () => `${base}/slow/v1 did not answer within 1 seconds`],
  ]

  for (const [name, input, said] of cases) {
    it(`${name}: the person is told why, nothing is in user_providers`, async () => {
      const { add, records } = setup()
      const err = await failure(add(input()))
      expect(err?.code).toBe("PROVIDER_TEST_FAILED")
      expect(err?.message).toContain(said())
      expect(await records()).toHaveLength(0)
    })
  }

  it("trying again after a failure leaves no record either", async () => {
    const { add, records } = setup()
    for (let i = 0; i < 3; i++) expect((await failure(add(ollama(`${base}/err`))))?.code).toBe("PROVIDER_TEST_FAILED")
    for (let i = 0; i < 3; i++) expect((await failure(add(custom(`${base}/err/v1`))))?.code).toBe("PROVIDER_TEST_FAILED")
    expect(await records()).toHaveLength(0)
  })

  it("a success after failures leaves exactly one record, active, with its models", async () => {
    const { add, records } = setup()
    await failure(add(ollama(`${base}/err`)))
    await failure(add(ollama(`${base}/nomodels`)))
    const res = await add(ollama(`${base}/good`))
    expect(res.provider.test.ok).toBe(true)
    const saved = await records()
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ providerType: "ollama", status: "active", config: { baseUrl: `${base}/good` } })
    expect(saved[0].models.length).toBeGreaterThan(0)
  })

  it("a Custom endpoint that needs a key: a wrong key fails clean, the right key saves one record", async () => {
    const { add, records } = setup()
    await failure(add(custom(`${base}/auth/v1`, "wrong-key")))
    await failure(add(custom(`${base}/auth/v1`, "wrong-key")))
    const res = await add(custom(`${base}/auth/v1`, "right-key"))
    expect(res.provider.test.ok).toBe(true)
    expect(await records()).toHaveLength(1)
  })

  it("a slow endpoint that answers after the person was told it timed out leaves no record behind", async () => {
    const { add, records } = setup()
    await failure(add(ollama(`${base}/slow`)))
    await new Promise((r) => setTimeout(r, 2000))
    expect(await records()).toHaveLength(0)
  })
})

describe.if(cloud)("cloud: exactly as on dev", () => {
  it("Custom, nothing listens: the same error reaches the person and the record stays, as on dev", async () => {
    const { add, records } = setup()
    const err = await failure(add(custom(`http://127.0.0.1:${closedPort}/v1`)))
    expect(err?.err?.constructor?.name).toBe("Error")
    expect(err?.code).toBeUndefined()
    expect(err?.message).toContain("could not discover models")
    expect(await records()).toHaveLength(1)
  })

  it("Custom, answers with no models, twice: the second try reuses the record of the first", async () => {
    // Adding the same provider again (same type, address and key) reuses it on both
    // editions (Pablo, 2026-12-02): a retry no longer leaves a second record.
    const { add, records } = setup()
    expect(await failure(add(custom(`${base}/nomodels/v1`)))).not.toBeNull()
    expect(await failure(add(custom(`${base}/nomodels/v1`)))).not.toBeNull()
    expect(await records()).toHaveLength(1)
  })

  it("Custom that answers: one record, as before", async () => {
    const { add, records } = setup()
    const res = await add(custom(`${base}/good/v1`))
    expect(res.provider.test.ok).toBe(true)
    expect(await records()).toHaveLength(1)
  })

  it("a test that answers not ok: the provider is saved and the result returned, as before", async () => {
    const { add, records, service } = setup()
    spies.push(spyOn(service, "testProvider").mockImplementation(async () => ({ ok: false, error: "No models discovered for this provider" })))
    const res = await add(custom(`${base}/good/v1`, "k"))
    expect(res.provider.test).toEqual({ ok: false, error: "No models discovered for this provider" })
    expect(await records()).toHaveLength(1)
  })

  it("a slow test is not cut short", async () => {
    addDeadline.ms = 50
    const { add, records, service } = setup()
    spies.push(
      spyOn(service, "testProvider").mockImplementation(
        () => new Promise((r) => setTimeout(() => r({ ok: true, models: [] }), 200)),
      ),
    )
    const res = await add(custom(`${base}/good/v1`, "k"))
    expect(res.provider.test.ok).toBe(true)
    expect(await records()).toHaveLength(1)
  })

  it("local Ollama is still refused before anything is saved", async () => {
    const { add, records } = setup()
    expect((await failure(add(ollama(`${base}/good`))))?.code).toBe("PROVIDER_NOT_AVAILABLE_IN_EDITION")
    expect(await records()).toHaveLength(0)
  })
})

describe("an admin whose Teros has no model left", () => {
  it("is told plainly in the chat that no model is connected and where to connect one", () => {
    const n = normalizeError(new Error(NO_MODEL_FOR_ADMIN))
    expect(n.i18nKey).toBe("onboarding.noModelForAdmin")
    expect(n.recoverable).toBe(false)
  })

  it("the cloud message for a person with no provider is normalized as before", () => {
    const n = normalizeError(
      new Error("No AI provider is configured. Go to Providers in your settings to add one (e.g. Anthropic, OpenAI), then assign it to this agent."),
    )
    expect(n.i18nKey).toBe("errors.normalized.unknown")
  })
})

describe("the boot model sync and a local Ollama", () => {
  const discovered = [{ modelId: "ollama-qwen3-0-6b" }]

  it.if(!cloud)("self-hosted: keeps the models the Ollama server listed and adds no catalog names to it", () => {
    expect(catalogFeedsProvider("ollama")).toBe(false)
    expect(catalogOrphanModelIds("ollama", discovered, MODEL_DEFINITIONS)).toEqual([])
  })

  it.if(cloud)("cloud: unchanged", () => {
    expect(catalogFeedsProvider("ollama")).toBe(true)
    expect(catalogOrphanModelIds("ollama", discovered, MODEL_DEFINITIONS)).toEqual(["ollama-qwen3-0-6b"])
  })

  it("catalog-backed providers are fed and pruned as before in both editions", () => {
    expect(catalogFeedsProvider("anthropic")).toBe(true)
    expect(catalogFeedsProvider("anthropic", true)).toBe(true)
    expect(catalogFeedsProvider("ollama", true)).toBe(true)
    expect(catalogFeedsProvider("ollama", false)).toBe(false)
  })
})

describe.if(!cloud)("self-hosted: the provider an admin adds becomes the default when the Teros has none", () => {
  const defaults = async (records: () => Promise<any[]>) =>
    (await records()).filter((p) => p.isDefault === true).map((p) => p.displayName)

  it("no provider yet: the one added that answers is the default", async () => {
    const { add, records } = setup()
    await add({ ...custom(`${base}/good/v1`), displayName: "First" })
    expect(await defaults(records)).toEqual(["First"])
  })

  it("a second provider added later does not take the default away", async () => {
    const { add, records } = setup()
    await add({ ...custom(`${base}/good/v1`), displayName: "First" })
    // Another key makes it another provider: the same address and key would reuse the first.
    await add({ ...custom(`${base}/good/v1`, "second-key"), displayName: "Second" })
    expect(await defaults(records)).toEqual(["First"])
    expect(await records()).toHaveLength(2)
  })

  it("the default is deleted, a new one is added: the new one is the default", async () => {
    const { add, records, handlers } = setup()
    const first = await add({ ...custom(`${base}/good/v1`), displayName: "First" })
    await handlers["provider.delete"](ctx(ADMIN), { providerId: first.provider.providerId })
    expect(await records()).toHaveLength(0)
    await add({ ...custom(`${base}/good/v1`), displayName: "Replacement" })
    expect(await defaults(records)).toEqual(["Replacement"])
  })

  it("a failed add changes no default", async () => {
    const { add, records } = setup()
    expect((await failure(add(custom(`${base}/err/v1`))))?.code).toBe("PROVIDER_TEST_FAILED")
    expect(await records()).toHaveLength(0)
    await add({ ...custom(`${base}/good/v1`), displayName: "First" })
    expect((await failure(add(custom(`${base}/err/v1`))))?.code).toBe("PROVIDER_TEST_FAILED")
    expect(await defaults(records)).toEqual(["First"])
  })

  it("a default that is no longer active is replaced by the one added", async () => {
    const { db, add, records } = setup()
    db.seed("user_providers", [
      { providerId: "prov_old", userId: ADMIN, providerType: "openai", displayName: "Old", status: "error", isDefault: true, models: [], createdAt: "2026-01-01" },
    ])
    await add({ ...custom(`${base}/good/v1`), displayName: "New" })
    expect(await defaults(records)).toEqual(["New"])
  })

  it("another admin's default that answered stays the default of the Teros; one that never answered gives way", async () => {
    for (const [theirs, expected] of [
      [{ models: [{ modelId: "gpt" }], lastTestedAt: "2026-01-01" }, "Theirs"],
      [{ models: [] }, "Mine"],
    ] as const) {
      const { db, add, records } = setup()
      db.seed("users", [{ userId: "user_admin2", role: "admin", status: "active", profile: { email: "b@x" }, createdAt: new Date("2026-01-02") }])
      db.seed("user_providers", [
        { providerId: "prov_b", userId: "user_admin2", providerType: "openai", displayName: "Theirs", status: "active", isDefault: true, createdAt: "2026-01-01", ...theirs },
      ])
      await add({ ...custom(`${base}/good/v1`), displayName: "Mine" })
      expect(await defaults(records)).toEqual([expected])
    }
  })
})

describe.if(cloud)("cloud: the handler makes no provider the default, as on dev", () => {
  it("the first provider added is saved without isDefault", async () => {
    const { add, records } = setup()
    await add(custom(`${base}/good/v1`, "k"))
    const saved = await records()
    expect(saved).toHaveLength(1)
    expect(saved[0].isDefault).toBeUndefined()
  })
})
