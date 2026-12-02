import type { MemoryActivateResult, MemoryState } from "@teros/shared"

export type MemoryScreen = "choose" | "local" | "online" | "active"

export interface MemoryFixture {
  screen: MemoryScreen
  state: MemoryState
  failure?: Extract<MemoryActivateResult, { ok: false }>
}

const defaults: MemoryState["defaults"] = {
  ollamaBaseUrl: "http://host.docker.internal:11434/v1",
  ollamaModel: "nomic-embed-text",
  ollamaVectorSize: 768,
  qdrantUrl: "http://qdrant:6333",
  ollamaPullCommand: "ollama pull nomic-embed-text",
  onlineModels: [
    { id: "text-embedding-3-small", vectorSize: 1536, recommended: true },
    { id: "text-embedding-3-large", vectorSize: 3072, recommended: false },
  ],
}

const ollama = (state: "ready" | "missing" | "unreachable", hasModel = false): MemoryState["ollama"] => ({
  state,
  baseUrl: defaults.ollamaBaseUrl,
  model: defaults.ollamaModel,
  hasModel,
  models: hasModel ? [defaults.ollamaModel] : [],
})

const base: MemoryState = {
  configured: false,
  config: null,
  check: null,
  ollama: ollama("missing"),
  pull: null,
  accounts: [],
  defaults,
}

const openai = [{ id: "p1", name: "OpenAI", baseUrl: "https://api.openai.com/v1" }]

export const MEMORY_FIXTURES: Record<string, MemoryFixture> = {
  choose: { screen: "choose", state: base },
  "local-no-ollama": { screen: "local", state: base },
  "local-no-model": { screen: "local", state: { ...base, ollama: ollama("ready") } },
  "local-pulling": {
    screen: "local",
    state: {
      ...base,
      ollama: ollama("ready"),
      pull: { state: "running", model: defaults.ollamaModel, status: "pulling", completedBytes: 118_000_000, totalBytes: 274_000_000 },
    },
  },
  "local-ready": { screen: "local", state: { ...base, ollama: ollama("ready", true) } },
  "local-ollama-error": { screen: "local", state: { ...base, ollama: ollama("unreachable") } },
  online: { screen: "online", state: { ...base, accounts: openai } },
  "online-no-account": { screen: "online", state: base },
  "online-error": {
    screen: "online",
    state: { ...base, accounts: openai },
    failure: { ok: false, code: "rejected_key", message: "", detail: "401 · invalid_api_key" },
  },
  active: {
    screen: "active",
    state: {
      ...base,
      configured: true,
      ollama: ollama("ready", true),
      config: { service: "ollama", baseUrl: defaults.ollamaBaseUrl, model: defaults.ollamaModel, vectorSize: 768, qdrantUrl: defaults.qdrantUrl },
      check: { ok: true, message: "ready" },
    },
  },
  "active-online": {
    screen: "active",
    state: {
      ...base,
      configured: true,
      accounts: openai,
      config: { service: "openai", baseUrl: "https://api.openai.com/v1", model: "text-embedding-3-small", vectorSize: 1536, qdrantUrl: defaults.qdrantUrl },
      check: { ok: true, message: "ready" },
    },
  },
}

function originalSearch(): string {
  try {
    const nav = (globalThis as { performance?: Performance }).performance?.getEntriesByType?.("navigation")?.[0] as
      | PerformanceNavigationTiming
      | undefined
    return nav?.name ? new URL(nav.name).search : ""
  } catch {
    return ""
  }
}

function storedState(): string {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage?.getItem("teros.setupState") ?? ""
  } catch {
    return ""
  }
}

export function fixtureFromLocation(search?: string): string | null {
  const live = search ?? (globalThis as { location?: { search?: string } }).location?.search ?? ""
  const candidates = [new URLSearchParams(live).get("setupState"), new URLSearchParams(originalSearch()).get("setupState"), storedState()]
  return candidates.find((name): name is string => !!name && name in MEMORY_FIXTURES) ?? null
}
