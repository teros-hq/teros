import type { ToolConfig, ToolContext } from "@teros/mca-sdk"
import { callBackend } from "./bridge"

export type StepState = "done" | "failed" | "running" | "pending"

export interface AssistStep {
  id: string
  state: StepState
  detail?: string
}

export interface AssistResult {
  area: "overview" | "memory" | "voice" | "mail"
  steps: AssistStep[]
  done: boolean
  ok: boolean
  jobId?: string
  facts?: Record<string, unknown>
  next?: string
}

type Call = <T = unknown>(action: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>

interface Row {
  id: string
  title: string
  state: "ready" | "missing" | "broken" | "unavailable"
  level?: string
  reason?: { code?: string; params?: Record<string, string> } | string
  detail?: string
  fields?: Array<{ key: string; secret?: boolean; isSet?: boolean; value?: string }>
  local?: LocalView
}

interface LocalView {
  offer?: {
    host?: { memoryAvailableBytes?: number; diskFreeBytes?: number; supported?: boolean }
    variants?: Array<{ id: string; downloadBytes: number; diskBytes: number; memoryBytes: number; recommended: boolean; problem?: { code: string } }>
    defaultVariant?: string
    problem?: { code: string }
  }
  status?: { phase: string; variant?: string; steps?: Array<{ id: string; state: string; doneBytes?: number; totalBytes?: number }>; problem?: { code: string; params?: Record<string, string> } }
  active?: boolean
}

interface MemoryState {
  configured: boolean
  config: { service: string; baseUrl: string; model: string } | null
  check: { ok: boolean; message: string; code?: string } | null
  ollama: { state: "ready" | "missing" | "unreachable"; baseUrl: string; model: string; hasModel: boolean; models: string[] }
  pull: { state: "running" | "done" | "failed" | "cancelled"; model: string; completedBytes: number; totalBytes: number; error?: string } | null
  accounts: Array<{ id: string; name: string }>
  defaults: { ollamaBaseUrl: string; ollamaModel: string; ollamaPullCommand: string }
}

const READ = { readOnlyHint: true, idempotentHint: true } as const
const CONFIRM = { readOnlyHint: false, alwaysAsk: true } as const

const WAIT_MS = 90_000
const POLL_MS = 1_500

export function result(data: AssistResult) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data }
}

export function gb(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return ""
  const value = bytes / 1_000_000_000
  return value >= 1 ? `${value.toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function stateWord(row: Pick<Row, "state" | "level">): "working" | "active" | "off" | "broken" {
  if (row.state === "broken") return "broken"
  if (row.state === "ready") return row.level === "required" ? "working" : "active"
  return "off"
}

function caller(context: ToolContext): Call {
  return (action, params = {}, timeoutMs = 20_000) => callBackend(context, action, params, timeoutMs)
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

interface Job {
  id: string
  area: AssistResult["area"]
  steps: AssistStep[]
  done: boolean
  ok: boolean
  facts: Record<string, unknown>
  next?: string
  finished: Promise<void>
}

const jobs = new Map<string, Job>()
let counter = 0

function snapshot(job: Job): AssistResult {
  return {
    area: job.area,
    steps: job.steps.map((s) => ({ ...s })),
    done: job.done,
    ok: job.ok,
    jobId: job.id,
    facts: job.facts,
    ...(job.done
      ? job.next
        ? { next: job.next }
        : {}
      : { next: `Still working. Call setup-progress with jobId "${job.id}" to follow it.` }),
  }
}

export function startJob(
  area: AssistResult["area"],
  plan: AssistStep[],
  run: (job: { set: (id: string, state: StepState, detail?: string) => void; facts: Record<string, unknown> }) => Promise<string | undefined>,
): Job {
  counter += 1
  const job: Job = {
    id: `job_${Date.now().toString(36)}_${counter}`,
    area,
    steps: plan.map((s) => ({ ...s })),
    done: false,
    ok: false,
    facts: {},
    finished: Promise.resolve(),
  }
  const set = (id: string, state: StepState, detail?: string) => {
    const step = job.steps.find((s) => s.id === id)
    if (!step) return
    step.state = state
    if (detail !== undefined) step.detail = detail
  }
  job.finished = run({ set, facts: job.facts })
    .then((next) => {
      job.ok = job.steps.every((s) => s.state === "done")
      job.next = next
    })
    .catch((err) => {
      const running = job.steps.find((s) => s.state === "running") ?? job.steps.find((s) => s.state === "pending")
      if (running) {
        running.state = "failed"
        running.detail = running.detail ?? String(err?.message ?? err).slice(0, 200)
      }
      job.ok = false
      job.next = `It failed: ${String(err?.message ?? err).slice(0, 300)}`
    })
    .finally(() => {
      job.done = true
    })
  jobs.set(job.id, job)
  return job
}

export async function follow(job: Job, waitMs = WAIT_MS): Promise<AssistResult> {
  await Promise.race([job.finished, sleep(waitMs)])
  return snapshot(job)
}

export function resetJobs(): void {
  jobs.clear()
}

function memoryFacts(state: MemoryState) {
  return {
    configured: state.configured,
    service: state.config?.service ?? null,
    working: state.check?.ok ?? null,
    problem: state.check && !state.check.ok ? state.check.message : null,
    ollama: {
      state: state.ollama.state,
      address: state.ollama.baseUrl,
      model: state.ollama.model,
      modelDownloaded: state.ollama.state === "ready" ? state.ollama.hasModel : "unknown until Ollama answers",
    },
    onlineAccounts: state.accounts.map((a) => a.name),
    pullCommand: state.defaults.ollamaPullCommand,
  }
}

export async function checkMemory(call: Call): Promise<AssistResult> {
  const state = await call<MemoryState>("setup.memory-state", {})
  const o = state.ollama
  const steps: AssistStep[] = []
  if (state.configured && state.check?.ok) {
    steps.push({ id: "memory.active", state: "done", detail: state.config?.model })
    return { area: "memory", steps, done: true, ok: true, facts: memoryFacts(state) }
  }
  steps.push({ id: "ollama.found", state: o.state === "missing" ? "failed" : "done" })
  if (o.state !== "missing") {
    steps.push({ id: "ollama.reachable", state: o.state === "ready" ? "done" : "failed", detail: hostOf(o.baseUrl) })
  }
  if (o.state === "ready") steps.push({ id: "ollama.model", state: o.hasModel ? "done" : "failed", detail: o.model })
  const next =
    o.state === "missing"
      ? "Ollama is not on this computer. Recommend installing it from ollama.com, or memory online with an OpenAI account."
      : o.state === "unreachable"
        ? `Ollama is installed but Teros gets no answer at ${o.baseUrl}. It is not running, or it only accepts connections from this computer while Teros runs in Docker. The person must start it reachable (for example: OLLAMA_HOST=0.0.0.0 ollama serve); you cannot do it from here. Then check again.`
        : o.hasModel
          ? "Ollama answers and the model is there: memory can be turned on (enable-memory, download false)."
          : "Ollama answers; the model still has to be downloaded (enable-memory, download true)."
  return { area: "memory", steps, done: true, ok: steps.every((s) => s.state === "done"), facts: memoryFacts(state), next }
}

function voiceRow(rows: Row[]): Row | undefined {
  return rows.find((r) => r.id === "voice.notes")
}

export async function checkVoice(call: Call): Promise<AssistResult> {
  const view = await call<LocalView>("admin-community.local-service", { id: "voice.notes", op: "status" }).catch(() => null)
  const rows = (await call<{ rows: Row[] }>("admin-community.rows")).rows
  const row = voiceRow(rows)
  const steps: AssistStep[] = []
  if (row?.state === "ready") {
    steps.push({ id: "voice.active", state: "done" })
    return { area: "voice", steps, done: true, ok: true, facts: { state: "active" } }
  }
  const offer = view?.offer
  const variant =
    offer?.variants?.find((v) => v.id === "small") ??
    offer?.variants?.find((v) => v.id === offer?.defaultVariant) ??
    offer?.variants?.find((v) => v.recommended)
  const host = offer?.host
  if (!variant || !host) {
    steps.push({ id: "voice.local", state: "failed", detail: offer?.problem?.code ?? "unavailable" })
    return {
      area: "voice",
      steps,
      done: true,
      ok: false,
      facts: { localPossible: false, problem: offer?.problem?.code ?? "no local service on this install" },
      next: "Voice notes cannot be installed on this computer from Teros; recommend an online service (OpenAI or Groq) set in Configuración › Notas de voz.",
    }
  }
  const diskOk = variant.problem ? variant.problem.code !== "no_disk" : (host.diskFreeBytes ?? 0) >= variant.diskBytes
  const memOk = variant.problem ? variant.problem.code !== "no_memory" : (host.memoryAvailableBytes ?? 0) >= variant.memoryBytes
  steps.push({ id: "voice.disk", state: diskOk ? "done" : "failed" })
  steps.push({ id: "voice.memory", state: memOk ? "done" : "failed" })
  return {
    area: "voice",
    steps,
    done: true,
    ok: diskOk && memOk,
    facts: {
      localPossible: diskOk && memOk,
      variant: variant.id,
      download: gb(variant.downloadBytes),
      disk: gb(variant.diskBytes),
      memoryWhileRunning: gb(variant.memoryBytes),
      diskFree: gb(host.diskFreeBytes),
      memoryAvailable: gb(host.memoryAvailableBytes),
    },
    next: diskOk && memOk ? `This computer can run Whisper ${variant.id}: it can be installed here (enable-voice).` : "This computer is short of space or memory for Whisper; recommend an online service.",
  }
}

export async function checkMail(call: Call): Promise<AssistResult> {
  const rows = (await call<{ rows: Row[] }>("admin-community.rows")).rows
  const row = rows.find((r) => r.id === "email")
  const keySet = !!row?.fields?.some((f) => f.secret && f.isSet)
  const steps: AssistStep[] = [{ id: "mail.saved", state: keySet ? "done" : "failed" }]
  if (keySet) steps.push({ id: "mail.active", state: row?.state === "ready" ? "done" : "failed" })
  return {
    area: "mail",
    steps,
    done: true,
    ok: row?.state === "ready",
    facts: { state: row ? stateWord(row) : "off", keySet, reason: row?.reason ?? null },
    next: keySet
      ? "The Resend key is saved. If the person has not received the test email yet, run test-setup-row with id email."
      : "No Resend key yet: guide the person through Resend, then call show-setup-row-form with id email so they type the key in the chat form, never in a message.",
  }
}

export async function overview(call: Call): Promise<AssistResult> {
  const rows = (await call<{ rows: Row[] }>("admin-community.rows")).rows
  const pick: Array<[string, string]> = [
    ["model.default", "overview.model"],
    ["memory", "overview.memory"],
    ["voice.notes", "overview.voice"],
    ["email", "overview.mail"],
  ]
  const steps: AssistStep[] = []
  const facts: Record<string, unknown> = {}
  for (const [id, step] of pick) {
    const row = rows.find((r) => r.id === id)
    if (!row) continue
    const word = stateWord(row)
    steps.push({ id: step, state: word === "working" || word === "active" ? "done" : word === "broken" ? "failed" : "pending", detail: word })
    facts[id] = { state: word, level: row.level, reason: row.reason ?? null }
  }
  return {
    area: "overview",
    steps,
    done: true,
    ok: true,
    facts,
    next: "The person already sees the areas that are off, each with a button to set it up. Answer in two or three short sentences, in their language: what already works (the AI model answers, since you are answering), that the rest are optional, which one you recommend first and why, and ask where they want to start. Do not repeat the list; no headings, no tables.",
  }
}

export function memoryPlan(input: { where: string; download: boolean; model: string }): AssistStep[] {
  return [
    ...(input.where === "local" && input.download ? [{ id: "memory.pull", state: "pending" as const, detail: input.model }] : []),
    { id: "memory.test", state: "pending" },
    { id: "memory.active", state: "pending" },
  ]
}

export function runMemory(call: Call, input: { where: "local" | "online"; download: boolean; model: string; accountId?: string }) {
  return startJob("memory", memoryPlan(input), async ({ set, facts }) => {
    if (input.where === "local" && input.download) {
      set("memory.pull", "running", input.model)
      let job = await call<MemoryState["pull"]>("setup.memory-pull", { model: input.model })
      while (job && job.state === "running") {
        await sleep(POLL_MS)
        job = (await call<MemoryState>("setup.memory-state", {})).pull
      }
      if (!job || job.state !== "done") {
        set("memory.pull", "failed", job?.error ?? job?.state ?? "no answer")
        return "The model download did not finish."
      }
      set("memory.pull", "done", input.model)
    }
    set("memory.test", "running")
    const outcome = await call<{ ok: boolean; message: string; code?: string }>(
      "setup.memory-activate",
      input.where === "local"
        ? { service: "ollama", model: input.model }
        : { service: "openai", ...(input.accountId ? { accountId: input.accountId } : {}) },
      60_000,
    )
    if (!outcome.ok) {
      set("memory.test", "failed", outcome.message)
      facts.problem = outcome.code ?? outcome.message
      return `The test failed: ${outcome.message}. Nothing was turned on.`
    }
    set("memory.test", "done")
    set("memory.active", "done")
    return "Memory is on for every agent from the next conversation. It can be seen or changed in Configuración › Memoria."
  })
}

export function voicePlan(variant: string, download?: string): AssistStep[] {
  return [
    { id: "voice.download", state: "pending", detail: download ? `${variant} · ${download}` : variant },
    { id: "voice.test", state: "pending" },
    { id: "voice.active", state: "pending" },
  ]
}

export function runVoice(call: Call, variant: string, download?: string) {
  return startJob("voice", voicePlan(variant, download), async ({ set, facts }) => {
    set("voice.download", "running")
    let view = await call<LocalView>("admin-community.local-service", { id: "voice.notes", op: "install", variant }, 60_000)
    const stepOf = (v: LocalView, id: string) => v.status?.steps?.find((s) => s.id === id)?.state
    for (;;) {
      const phase = view.status?.phase
      const files = stepOf(view, "files")
      const image = stepOf(view, "image")
      if ((files === "done" || files === "skipped") && (image === "done" || image === "skipped")) set("voice.download", "done")
      if (stepOf(view, "test") === "running") set("voice.test", "running")
      if (phase === "failed" || view.status?.problem) {
        const code = view.status?.problem?.code ?? "failed"
        facts.problem = code
        const failing = code === "test_failed" ? "voice.test" : "voice.download"
        set(failing, "failed", code)
        return `The install stopped: ${code}.`
      }
      if (phase === "ready" && view.active) break
      await sleep(POLL_MS)
      view = await call<LocalView>("admin-community.local-service", { id: "voice.notes", op: "status" })
    }
    set("voice.download", "done")
    set("voice.test", "done")
    set("voice.active", "done")
    return "Voice notes are on: anyone can press the microphone in a conversation. Whisper can be removed in Configuración › Notas de voz."
  })
}

const AREA = {
  type: "string",
  enum: ["overview", "memory", "voice", "mail"],
  description:
    "What to check: overview (every area of Configuración: AI model, memory, voice notes, email), memory (is Ollama here, does Teros reach it, is the model downloaded), voice (can this computer run Whisper: disk and memory), mail (is the Resend key saved, is email on).",
}

export const checkSetup: ToolConfig = {
  description:
    "Look at how Configuración is doing, read only, no permission needed. Each check comes back as a line the person sees in the chat (✓ or ✗) plus facts for you. Use it before recommending anything, and again after the person says they fixed something. Explain the result in plain words; recommend one option and say why.",
  parameters: { type: "object", properties: { area: AREA }, required: ["area"] },
  annotations: READ,
  handler: async (args, context: ToolContext) => {
    const call = caller(context)
    const area = args.area
    if (area === "memory") return result(await checkMemory(call))
    if (area === "voice") return result(await checkVoice(call))
    if (area === "mail") return result(await checkMail(call))
    return result(await overview(call))
  },
}

export const enableMemory: ToolConfig = {
  description:
    "Turn memory on. The chat first shows the person the plan (download the model if needed, a quick test, turn memory on for every agent) with Yes / No; nothing runs until they say yes, so do not ask in text as well: say in one short line what you are about to do and call this. Local uses Ollama on this computer (check-setup area memory first: download true only when the model is missing); online uses a connected OpenAI account. Answers when done, or with a jobId to follow with setup-progress.",
  parameters: {
    type: "object",
    properties: {
      where: { type: "string", enum: ["local", "online"], description: "local: Ollama on this computer. online: an OpenAI account." },
      download: { type: "boolean", description: "Local only: true to download the model into Ollama first." },
      model: { type: "string", description: "Local only: the Ollama embeddings model (default nomic-embed-text)." },
      accountId: { type: "string", description: "Online only: the connected OpenAI account to use (default: the first one)." },
    },
    required: ["where"],
  },
  annotations: CONFIRM,
  handler: async (args, context: ToolContext) => {
    const where = args.where === "online" ? "online" : "local"
    const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : "nomic-embed-text"
    const job = runMemory(caller(context), {
      where,
      download: where === "local" && args.download === true,
      model,
      ...(typeof args.accountId === "string" ? { accountId: args.accountId } : {}),
    })
    return result(await follow(job))
  },
}

export const enableVoice: ToolConfig = {
  description:
    "Install Whisper on this computer and turn voice notes on for everyone. The chat first shows the person the plan (download Whisper, leave it running and test it, turn voice notes on) with Yes / No; nothing runs until they say yes, so do not ask in text as well. Check-setup area voice first. Whisper size is Small for now. Answers when done, or with a jobId to follow with setup-progress.",
  parameters: {
    type: "object",
    properties: {
      variant: { type: "string", description: "Whisper size, as check-setup gives it (small)." },
    },
    required: ["variant"],
  },
  annotations: CONFIRM,
  handler: async (args, context: ToolContext) => {
    const variant = typeof args.variant === "string" && args.variant ? args.variant : "small"
    const call = caller(context)
    const view = await call<LocalView>("admin-community.local-service", { id: "voice.notes", op: "status" }).catch(() => null)
    const size = view?.offer?.variants?.find((v) => v.id === variant)?.downloadBytes
    const job = runVoice(call, variant, gb(size) || undefined)
    return result(await follow(job))
  },
}

export const setupProgress: ToolConfig = {
  description:
    "Follow a setup job started by enable-memory or enable-voice: waits up to 90 seconds and answers with each step's state. Call again while done is false.",
  parameters: {
    type: "object",
    properties: { jobId: { type: "string", description: "The jobId enable-memory or enable-voice answered with." } },
    required: ["jobId"],
  },
  annotations: READ,
  handler: async (args) => {
    const job = typeof args.jobId === "string" ? jobs.get(args.jobId) : undefined
    if (!job) throw new Error("No such job here (it may be from before a restart): run check-setup to see where things stand.")
    return result(await follow(job))
  },
}
