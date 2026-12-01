/**
 * Integration test: the community telemetry report built from a real database.
 *
 * Seeds every collection the report reads with marker strings in every field a
 * person can type (names, texts, emails, URLs, secrets) and asserts that none
 * of them reaches the report, that custom things are only counted, and that
 * the report has exactly the keys of schema version 1.
 *
 * Uses MONGODB_URI (default local :27017) with a unique db name that is dropped
 * afterwards. Skips silently if Mongo is down.
 *
 * @spec TELEM-AC-7 TELEM-AC-8 TELEM-AC-9 TELEM-AC-10 TELEM-AC-11 TELEM-NFR-3
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { type Db, MongoClient } from "mongodb"
import { buildTelemetryReport, type ReportInputs } from "../../src/services/telemetry/telemetry-report"
import { TelemetryStore } from "../../src/services/telemetry/telemetry-store"

const URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017"
const DB_NAME = `teros_test_telemetry_${Date.now()}`
const MARK = "ZZMARKERZZ"
const NOW = new Date("2026-12-01T12:00:00.000Z")
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)

let client: MongoClient
let db: Db
let available = false

async function seed() {
  await db.collection("users").insertMany([
    { userId: "user_1", profile: { displayName: `${MARK} name`, email: `${MARK}@${MARK}.example` }, status: "active" },
    { userId: "user_gone", profile: { displayName: MARK }, deletedAt: new Date() },
  ])
  await db.collection("workspaces").insertMany([1, 2, 3].map((n) => ({ workspaceId: `work_${n}`, name: `${MARK} ws ${n}` })))
  await db.collection("agents").insertMany(
    Array.from({ length: 7 }, (_, n) => ({
      agentId: `agent_${n}`,
      name: `${MARK} agent`,
      intro: MARK,
      context: MARK,
      selectedModelId: n === 0 ? "catalog-model" : n === 1 ? `${MARK}-local-model` : null,
    })),
  )
  await db.collection("apps").insertMany([
    { appId: "app_1", mcaId: "mca.teros.bash", name: `${MARK} bash` },
    { appId: "app_2", mcaId: `mca.${MARK}.custom`, name: MARK },
  ])
  await db.collection("mca_catalog").insertMany([
    { mcaId: "mca.teros.bash", name: "Bash", author: { name: "Teros Team", email: "hello@teros.ai" } },
    { mcaId: "mca.github", name: "GitHub", author: { name: "Teros Team", email: "hello@teros.ai" } },
    { mcaId: `mca.${MARK}.custom`, name: MARK, author: { name: MARK, email: `${MARK}@example.com` } },
  ])
  await db.collection("user_providers").insertMany([
    { providerId: "p1", userId: "user_1", providerType: "anthropic", displayName: MARK, status: "active", defaultModelId: "catalog-model", config: { apiKey: `sk-${MARK}`, baseUrl: `https://${MARK}.example` } },
    { providerId: "p2", userId: "user_1", providerType: "openai-compatible", displayName: MARK, status: "active", defaultModelId: `${MARK}-endpoint-model` },
    { providerId: "p3", userId: "user_1", providerType: `${MARK}-type`, status: "active" },
    { providerId: "p4", userId: "user_1", providerType: "anthropic", status: "disabled" },
  ])
  await db.collection("automate_starters").insertOne({ starterId: "s1", name: MARK })
  await db.collection("automate_executions").insertMany([
    { executionId: "e1", createdAt: ago(1).toISOString(), error: MARK },
    { executionId: "e2", createdAt: ago(30).toISOString() },
  ])
  await db.collection("todo_nodes").insertMany([
    { nodeId: "t1", kind: "task", state: "done", text: MARK, description: MARK, updatedAt: ago(2).getTime() },
    { nodeId: "t2", kind: "task", state: "done", text: MARK, updatedAt: ago(40).getTime() },
    { nodeId: "t3", kind: "task", state: "working", text: MARK, updatedAt: ago(1).getTime() },
    { nodeId: "g1", kind: "group", text: MARK, updatedAt: ago(1).getTime() },
  ])
  await db.collection("voice_sessions").insertMany([
    { sessionId: "v1", startedAt: ago(3) },
    { sessionId: "v2", startedAt: ago(50) },
  ])
  await db.collection("channels").insertMany([
    { channelId: "ch_live", lastMessageAt: ago(1).toISOString(), metadata: { name: MARK } },
    { channelId: "ch_live2", lastMessageAt: ago(5).toISOString(), metadata: { name: MARK } },
    { channelId: "ch_old", lastMessageAt: ago(100).toISOString(), metadata: { name: MARK } },
  ])
  await db.collection("channel_messages").createIndex({ channelId: 1, timestamp: 1 })
  const msg = (channelId: string, hoursAgo: number, rest: Record<string, unknown>) => ({
    messageId: `m_${Math.random().toString(36).slice(2)}`,
    channelId,
    timestamp: ago(hoursAgo).toISOString(),
    ...rest,
  })
  const user = (channelId: string, h: number) =>
    msg(channelId, h, { role: "user", userId: "user_1", sender: { type: "user", id: "user_1", name: MARK }, content: { type: "text", text: `${MARK} hello` } })
  const tool = (channelId: string, h: number, mcaId: string, status: string, turnId: string, agentId = "agent_0") =>
    msg(channelId, h, {
      role: "assistant",
      agentId,
      turnId,
      sender: { type: "agent", id: agentId, name: MARK },
      content: { type: "tool_execution", toolName: `${MARK}_tool`, mcaId, status, input: { command: MARK }, output: MARK, error: MARK },
    })
  await db.collection("channel_messages").insertMany([
    user("ch_live", 3),
    user("ch_live", 2),
    user("ch_live2", 5),
    msg("ch_live", 2.9, { role: "assistant", agentId: "agent_0", turnId: "turn_1", content: { type: "text", text: MARK } }),
    tool("ch_live", 2.8, "mca.teros.bash", "completed", "turn_1"),
    tool("ch_live", 2.7, "mca.teros.bash", "failed", "turn_1"),
    tool("ch_live", 1.9, "mca.github", "completed", "turn_2"),
    tool("ch_live2", 4.9, `mca.${MARK}.custom`, "failed", "turn_3", "agent_1"),
    tool("ch_live2", 4.8, "mca.not-in-catalog", "completed", "turn_3", "agent_1"),
    msg("ch_live", 1.8, { role: "assistant", agentId: "agent_0", content: { type: "error", errorType: "llm", userMessage: MARK, technicalMessage: MARK } }),
    msg("ch_live", 1.7, { role: "assistant", agentId: "agent_0", content: { type: "error", errorType: `${MARK} free text with spaces`, userMessage: MARK } }),
    msg("ch_live", 1.6, { role: "system", content: { type: "event", eventType: MARK, description: MARK } }),
    // Outside the window, in a conversation that is still active.
    user("ch_live", 30),
    // In a conversation with no activity in the window.
    user("ch_old", 100),
  ])
}

function inputs(over: Partial<ReportInputs> = {}): ReportInputs {
  return {
    db,
    now: NOW,
    installId: "3f6c1c0e-1111-4222-8333-444455556666",
    installedAt: new Date("2026-11-30T08:00:00Z"),
    processStartedAt: ago(37.5),
    starts: [ago(37.5), ago(2), ago(1)],
    version: "1.5.0",
    imageTag: "1.5.0",
    platform: "linux",
    arch: "x64",
    cpuCount: 8,
    memoryBytes: 12 * 1024 ** 3,
    knownProviderTypes: new Set(["anthropic", "openai-compatible", "ollama"]),
    catalogModelIds: new Set(["catalog-model"]),
    email: () => true,
    voice: () => false,
    signIn: () => ({ google: false, github: true, microsoft: false }),
    autologin: true,
    qdrantVersion: async () => "1.12.4",
    ...over,
  }
}

beforeAll(async () => {
  try {
    client = await MongoClient.connect(URI, { serverSelectionTimeoutMS: 3000 })
    db = client.db(DB_NAME)
    await seed()
    available = true
  } catch (err) {
    console.warn("[community telemetry test] Mongo unreachable — skipping", err)
    if (process.env.CI) throw new Error("MongoDB is unreachable: in CI this suite must run, not skip")
  }
})

afterAll(async () => {
  if (available) await db.dropDatabase()
  await client?.close()
})

describe("community telemetry report", () => {
  it("has exactly the fields of schema version 1", async () => {
    if (!available) return
    const report = await buildTelemetryReport(inputs())
    expect(report).toEqual({
      schemaVersion: 1,
      installId: "3f6c1c0e-1111-4222-8333-444455556666",
      sentAt: NOW.toISOString(),
      window: { start: ago(24).toISOString(), end: NOW.toISOString() },
      install: {
        version: "1.5.0",
        edition: "community",
        imageTag: "1.5.0",
        installedOn: "2026-11-30",
        uptimeHours: 37,
        os: "linux",
        arch: "x64",
        hardware: { cpus: "5-8", memoryGb: "8-16" },
        mongoVersion: expect.stringMatching(/^\d+\.\d+$/),
        qdrantVersion: "1.12",
      },
      config: {
        providers: { anthropic: 1, "openai-compatible": 1, custom: 1 },
        models: { catalog: ["catalog-model"], custom: 2 },
        email: true,
        signIn: { google: false, github: true, microsoft: false },
        autologin: true,
        voice: false,
      },
      size: {
        users: "1",
        workspaces: "2-5",
        agents: "6-20",
        appsInstalled: "2-5",
        automations: "1",
        tasks: "2-5",
        conversations: "2-5",
      },
      activity: {
        activeUsers: 1,
        activeAgents: 2,
        conversations: 2,
        userMessages: 3,
        agentTurns: 3,
        automateRuns: 1,
        tasksCompleted: 1,
        voiceSessions: 1,
        apps: {
          "mca.teros.bash": { calls: 2, errors: 1 },
          "mca.github": { calls: 1, errors: 0 },
          custom: { calls: 2, errors: 1 },
        },
      },
      health: { turnErrors: { llm: 1, other: 1 }, backendStarts: 2 },
    })
  })

  it("carries nothing a person typed or named", async () => {
    if (!available) return
    const text = JSON.stringify(await buildTelemetryReport(inputs()))
    expect(text).not.toContain(MARK)
    expect(text).not.toContain("user_1")
    expect(text).not.toContain("agent_0")
    expect(text).not.toContain("example")
  })

  it("leaves a field null when its source fails, and still builds", async () => {
    if (!available) return
    const report = await buildTelemetryReport(
      inputs({
        imageTag: `registry.${MARK}.example/teros:1.5.0`,
        qdrantVersion: async () => {
          throw new Error("qdrant down")
        },
        email: () => {
          throw new Error("no secrets")
        },
      }),
    )
    expect(report.install.qdrantVersion).toBeNull()
    expect(report.install.imageTag).toBeNull()
    expect(report.config.email).toBeNull()
    expect(report.activity.userMessages).toBe(3)
  })

  it("an install with no activity reports zeros, not nulls", async () => {
    if (!available) return
    const report = await buildTelemetryReport(inputs({ now: new Date("2027-06-01T00:00:00Z"), starts: [] }))
    expect(report.activity).toMatchObject({ activeUsers: 0, conversations: 0, userMessages: 0, agentTurns: 0, apps: {} })
    expect(report.health).toEqual({ turnErrors: {}, backendStarts: 0 })
  })
})

describe("telemetry store", () => {
  beforeEach(async () => {
    if (!available) return
    await db.collection("install_telemetry").deleteMany({})
  })

  it("creates one random install id and keeps it", async () => {
    if (!available) return
    const store = new TelemetryStore(db)
    const first = await store.ensure(NOW)
    const again = await new TelemetryStore(db).ensure(new Date())
    expect(first.installId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(again.installId).toBe(first.installId)
    expect(again.createdAt).toEqual(NOW)
  })

  it("lets one caller claim a report, then none until the gap has passed", async () => {
    if (!available) return
    const store = new TelemetryStore(db)
    await store.ensure(NOW)
    const gap = 20 * 3_600_000
    const claims = await Promise.all([store.claim(NOW, gap), store.claim(NOW, gap), store.claim(NOW, gap)])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(await store.claim(new Date(NOW.getTime() + 2 * 3_600_000), gap)).toBe(false)
    expect(await store.claim(new Date(NOW.getTime() + 24 * 3_600_000), gap)).toBe(true)
  })

  it("keeps the starts and the switch", async () => {
    if (!available) return
    const store = new TelemetryStore(db)
    await store.ensure(NOW)
    await store.recordStart(NOW)
    await store.setEnabled(false)
    const doc = await store.get()
    expect(doc?.starts).toEqual([NOW])
    expect(doc?.enabled).toBe(false)
  })
})
