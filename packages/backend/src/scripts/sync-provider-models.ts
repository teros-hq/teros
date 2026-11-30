/**
 * Sync Provider Models — diff the live provider APIs against our catalog
 *
 * `sync-models.ts` is a one-way projection: it copies MODEL_DEFINITIONS into
 * MongoDB and never asks upstream. So the catalog drifts in silence whenever a
 * provider ships or retires a model. This script closes that gap by asking the
 * providers themselves (`GET /v1/models`) and reporting the difference against
 * `packages/backend/src/models/providers/{anthropic,openai}.ts`.
 *
 * READ-ONLY. It never writes to the TS catalog and never writes to MongoDB.
 * There is deliberately no `--apply`: the TS definitions are the source of
 * truth and Mongo is their projection, so applying a change is a human
 * decision — the script only informs and prints the values to paste.
 *
 * Reported per provider:
 *   (a) in the catalog but NOT upstream
 *   (b) upstream but NOT in the catalog (non-chat families filtered out;
 *       `--all-upstream` lifts the filter)
 *   (c) in both, but `context.maxTokens` / `context.maxOutputTokens` differ
 *   (d) in both, but `capabilities.vision` / `capabilities.thinking` differ
 * plus `lifecycle`, `deprecated_at` and `retires_at` as upstream states them
 * (Anthropic: `lifecycle` + `deprecated_at` + `retires_at`; OpenAI exposes the
 * same intent as `shutdown_date`, which maps to our `retiresAt`), and the
 * retirements landing inside the next N days.
 *
 * Fields `/v1/models` does not publish are listed as "not comparable" instead
 * of being guessed: Anthropic exposes no function-calling flag (`server_tools`
 * is the provider's own server-side tools, not tool use) and no streaming flag;
 * OpenAI publishes neither context limits nor capabilities at all. Inventing a
 * `false` for `capabilities.tools` would be worse than no answer — an agent
 * would be told a working model can't call tools.
 *
 * Usage (from `packages/backend`):
 *   bun run src/scripts/sync-provider-models.ts
 *   bun run src/scripts/sync-provider-models.ts --provider anthropic
 *   bun run src/scripts/sync-provider-models.ts --json
 *   bun run src/scripts/sync-provider-models.ts --all-upstream
 *   bun run src/scripts/sync-provider-models.ts --upcoming-days 30
 *   bun run src/scripts/sync-provider-models.ts --limit 50
 *
 * NOT to be confused with its two siblings — they answer different questions:
 *   sync-models          TS definitions → MongoDB (writes; no network, never
 *                        compares against upstream)
 *   check-model-updates  catalog ↔ models.dev (public metadata, no credentials;
 *                        covers every provider)
 *   sync-provider-models catalog ↔ the providers' own /v1/models (live truth with
 *                        real credentials; anthropic + openai only, read-only)
 *
 * Credentials are read through the secrets manager (`.secrets/system/
 * anthropic.json` and `.secrets/system/openai.json`), never from process.env.
 * MongoDB is never touched, so this runs with the stack stopped.
 *
 * Exit codes: 0 = report printed; 1 = a credential could not be read (missing
 * file, empty apiKey, or upstream answered 401/403); 2 = bad arguments. A
 * network error or 5xx is reported in the output but does not fail the run —
 * the other provider still gets diffed.
 *
 * @spec — none, on purpose: `packages/backend/src/scripts/**` is outside the
 * `spec-check` source globs (see spec-check.config.json) and no spec owns the
 * model catalog, so an @spec key here would reference an undefined ID (E005).
 * Usage is documented above instead, like the sibling `check-model-updates.ts`.
 */

import { dirname, join } from "path"
import { fileURLToPath } from "url"

import { MODEL_DEFINITIONS } from "../models/definitions"
import type { ModelDefinition } from "../models/types"
import { secrets } from "../secrets/secrets-manager"

const __filename_local = fileURLToPath(import.meta.url)
const __dirname_local = dirname(__filename_local)

// ============================================================================
// CONSTANTS
// ============================================================================

const PROVIDERS = ["anthropic", "openai"] as const

const ANTHROPIC_URL = "https://api.anthropic.com/v1/models"
const OPENAI_URL = "https://api.openai.com/v1/models"
const ANTHROPIC_API_VERSION = "2023-06-01"

const DEFAULT_PAGE_SIZE = 100
const DEFAULT_UPCOMING_DAYS = 90
const REQUEST_TIMEOUT_MS = 30_000
/** Hard stop for a misbehaving pagination cursor (has_more never going false). */
const MAX_PAGES = 50

/**
 * Upstream families that are never catalog candidates: Teros agents need a
 * chat model with tool calling. Filtered out of category (b) so the report
 * isn't drowned by the ~50 non-chat ids OpenAI lists on the same endpoint.
 */
const NON_CHAT_PATTERNS: Record<ProviderKey, RegExp[]> = {
  anthropic: [],
  openai: [
    /^text-embedding/,
    /^omni-moderation/,
    /^tts-/,
    /-tts(?:-|$)/,
    /^whisper/,
    /-transcribe/,
    /-diarize/,
    /^gpt-image/,
    /^chatgpt-image/,
    /^gpt-realtime/,
    /^gpt-audio/,
    /^gpt-live-/,
    /^gpt-5-search-api/,
  ],
}

const NOT_COMPARABLE: Record<ProviderKey, string[]> = {
  anthropic: [
    "capabilities.tools — /v1/models has no function-calling flag (server_tools is the provider's own server-side tools)",
    "capabilities.streaming — not published",
  ],
  openai: [
    "context.maxTokens / context.maxOutputTokens — not published by /v1/models",
    "capabilities.vision / thinking / tools / streaming — not published by /v1/models",
  ],
}

// ============================================================================
// TYPES
// ============================================================================

export type ProviderKey = (typeof PROVIDERS)[number]

/** Upstream model, normalized from whatever shape the provider returns. */
export interface UpstreamModel {
  id: string
  displayName?: string
  createdAt?: string
  maxInputTokens?: number
  maxOutputTokens?: number
  vision?: boolean
  thinking?: boolean
  lifecycle?: string
  deprecatedAt?: string
  retiresAt?: string
}

export interface CliOptions {
  providers: ProviderKey[]
  json: boolean
  allUpstream: boolean
  upcomingDays: number
  limit: number
}

export interface OnlyInCatalogRow {
  modelId: string
  modelString: string
  status: ModelDefinition["status"]
}

/**
 * Upstream ids that are listed and pass the chat filter but must NOT be added to
 * the catalog. Without this, category (b) reads like a shopping list and the
 * next person re-does the same analysis — or worse, adds a model that cannot
 * serve a turn.
 */
const NOT_ACTIONABLE: Record<ProviderKey, Record<string, string>> = {
  anthropic: {},
  openai: {
    "chat-latest": "ChatGPT alias, not a selectable platform model",
    "gpt-5.2-pro": "Responses-API only — chat/completions answers \"not a chat model\"",
  },
}

export interface OnlyUpstreamRow {
  id: string
  displayName?: string
  createdAt?: string
  lifecycle?: string
  retiresAt?: string
  maxInputTokens?: number
  maxOutputTokens?: number
  vision?: boolean
  thinking?: boolean
  /** Why this upstream model should not simply be pasted into the catalog. */
  advice?: string
}

/**
 * Why a category-(b) entry is not a straightforward catalog addition: it retires
 * too soon to be worth adopting, or it is a known non-selectable endpoint.
 */
export function adoptionAdvice(
  provider: ProviderKey,
  model: UpstreamModel,
  now: Date,
  upcomingDays: number,
): string | undefined {
  const known = NOT_ACTIONABLE[provider][model.id]
  if (known) return `do not add — ${known}`
  const remaining = daysUntil(model.retiresAt, now)
  if (remaining !== null && remaining < 0) return "do not add — already past its shutdown date"
  if (remaining !== null && remaining <= upcomingDays) {
    return `deprioritise — retires in ${remaining}d`
  }
  return undefined
}

export interface ContextDrift {
  modelId: string
  modelString: string
  upstreamId: string
  field: "context.maxTokens" | "context.maxOutputTokens"
  ours: number
  upstream: number
}

export interface CapabilityDrift {
  modelId: string
  modelString: string
  upstreamId: string
  field: "capabilities.vision" | "capabilities.thinking"
  ours: boolean | undefined
  upstream: boolean
}

export interface LifecycleRow {
  modelId: string
  modelString: string
  upstreamId: string
  oursStatus: ModelDefinition["status"]
  lifecycle?: string
  deprecatedAt?: string
  retiresAt?: string
  ourRetiresAt?: string
  warnings: string[]
}

export interface ProviderReport {
  provider: ProviderKey
  catalogCount: number
  upstreamCount: number
  onlyInCatalog: OnlyInCatalogRow[]
  onlyUpstream: OnlyUpstreamRow[]
  contextDrift: ContextDrift[]
  capabilityDrift: CapabilityDrift[]
  lifecycle: LifecycleRow[]
  upcomingRetirements: LifecycleRow[]
  ignoredNonChat: number
  notComparable: string[]
}

export interface FetchOutcome {
  provider: ProviderKey
  models: UpstreamModel[]
  /** Kept so the second-pass verification can call /v1/models/{id} without re-reading secrets. */
  apiKey?: string
  /** Set when the provider could not be diffed. `credential` failures exit 1. */
  failure?: { kind: "credential" | "http" | "network"; message: string }
}

/** A credential we could not read — drives exit code 1. */
export class CredentialError extends Error {}

interface AnthropicModelPayload {
  data?: AnthropicRawModel[]
  has_more?: boolean
  last_id?: string | null
}

interface AnthropicRawModel {
  id?: string
  display_name?: string
  created_at?: string
  max_input_tokens?: number
  max_tokens?: number
  capabilities?: {
    image_input?: { supported?: boolean }
    thinking?: { supported?: boolean }
  }
  lifecycle?: string
  deprecated_at?: string | null
  retires_at?: string | null
}

interface OpenAiModelPayload {
  data?: OpenAiRawModel[]
}

interface OpenAiRawModel {
  id?: string
  created?: number
  shutdown_date?: string | null
}

// ============================================================================
// PURE HELPERS
// ============================================================================

/** `claude-opus-4-5-20251101` → `claude-opus-4-5` · `gpt-5.4-2026-03-05` → `gpt-5.4` */
export function stripSnapshotSuffix(id: string): string {
  return id.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, "")
}

/** ISO datetime or date → `YYYY-MM-DD` (`2026-11-30T17:00:00Z` → `2026-11-30`). */
export function toDateOnly(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  const dateOnly = trimmed.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(dateOnly) ? dateOnly : undefined
}

/** Whole days from `now` to `date`; null when the date is unparsable. */
export function daysUntil(date: string | undefined, now: Date): number | null {
  const dateOnly = toDateOnly(date)
  if (!dateOnly) return null
  const target = Date.parse(`${dateOnly}T00:00:00Z`)
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(target) || Number.isNaN(today)) return null
  return Math.round((target - today) / 86_400_000)
}

function isDitableProvider(value: string): value is ProviderKey {
  return (PROVIDERS as readonly string[]).includes(value)
}

function formatNumber(value: number | undefined): string {
  return typeof value === "number" ? value.toLocaleString("en-US") : "—"
}

function formatFlag(value: boolean | undefined): string {
  return typeof value === "boolean" ? (value ? "yes" : "no") : "—"
}

/** Non-chat upstream families are not catalog candidates. */
export function isNonChat(provider: ProviderKey, id: string): boolean {
  return NON_CHAT_PATTERNS[provider].some((pattern) => pattern.test(id))
}

// ============================================================================
// ARGS
// ============================================================================

export function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    providers: [...PROVIDERS],
    json: false,
    allUpstream: false,
    upcomingDays: DEFAULT_UPCOMING_DAYS,
    limit: DEFAULT_PAGE_SIZE,
  }

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--json") {
      opts.json = true
    } else if (arg === "--all-upstream") {
      opts.allUpstream = true
    } else if (arg === "--provider") {
      const value = argv[++index]
      if (value === "all") opts.providers = [...PROVIDERS]
      else if (isDitableProvider(value)) opts.providers = [value]
      else
        throw new Error(
          `--provider expects one of: all, ${PROVIDERS.join(", ")} (got ${value ?? "nothing"})`,
        )
    } else if (arg === "--upcoming-days") {
      const value = Number(argv[++index])
      if (!Number.isFinite(value) || value <= 0)
        throw new Error("--upcoming-days expects a positive number of days")
      opts.upcomingDays = value
    } else if (arg === "--limit") {
      const value = Number(argv[++index])
      if (!Number.isInteger(value) || value <= 0)
        throw new Error("--limit expects a positive integer")
      opts.limit = value
    } else if (arg === "--apply") {
      throw new Error(
        "--apply does not exist: this script only reports. The TS catalog is the source of " +
          "truth — edit packages/backend/src/models/providers/*.ts by hand.",
      )
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return opts
}

// ============================================================================
// FETCHERS
// ============================================================================

async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  if (!response.ok) {
    const body = await response.text().catch((error: unknown) => {
      console.error(`   ⚠️  Could not read the error body of GET ${url}:`, (error as Error).message)
      return ""
    })
    const detail = body ? `: ${body.replace(/\s+/g, " ").slice(0, 300)}` : ""
    const error = new Error(`GET ${url} → HTTP ${response.status}${detail}`) as Error & {
      status?: number
    }
    error.status = response.status
    throw error
  }
  return (await response.json()) as T
}

function normalizeAnthropic(raw: AnthropicRawModel): UpstreamModel | null {
  if (!raw.id) return null
  return {
    id: raw.id,
    displayName: raw.display_name,
    createdAt: raw.created_at,
    maxInputTokens: raw.max_input_tokens,
    maxOutputTokens: raw.max_tokens,
    vision: raw.capabilities?.image_input?.supported,
    thinking: raw.capabilities?.thinking?.supported,
    lifecycle: raw.lifecycle,
    deprecatedAt: toDateOnly(raw.deprecated_at),
    retiresAt: toDateOnly(raw.retires_at),
  }
}

function normalizeOpenAi(raw: OpenAiRawModel): UpstreamModel | null {
  if (!raw.id) return null
  return {
    id: raw.id,
    createdAt:
      typeof raw.created === "number"
        ? new Date(raw.created * 1000).toISOString()
        : undefined,
    // OpenAI calls it shutdown_date; it means exactly our retiresAt.
    retiresAt: toDateOnly(raw.shutdown_date),
  }
}

/** Anthropic: `has_more` + `last_id`, resumed with `after_id`. */
export async function fetchAnthropicModels(apiKey: string, limit: number): Promise<UpstreamModel[]> {
  const models: UpstreamModel[] = []
  const seen = new Set<string>()
  let afterId: string | null = null

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(ANTHROPIC_URL)
    url.searchParams.set("limit", String(limit))
    if (afterId) url.searchParams.set("after_id", afterId)

    const payload = await requestJson<AnthropicModelPayload>(url.toString(), {
      headers: { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_API_VERSION },
    })

    for (const raw of payload.data ?? []) {
      const model = normalizeAnthropic(raw)
      if (!model || seen.has(model.id)) continue
      seen.add(model.id)
      models.push(model)
    }

    if (!payload.has_more) return models
    if (!payload.last_id) {
      console.error(
        `   ⚠️  Anthropic reported has_more without last_id — pagination stops at ${models.length} models`,
      )
      return models
    }
    afterId = payload.last_id
  }

  console.error(`   ⚠️  Anthropic pagination hit the ${MAX_PAGES}-page ceiling (${models.length} models)`)
  return models
}

/** OpenAI: a single unpaginated list today, but honor has_more if it appears. */
export async function fetchOpenAiModels(apiKey: string, limit: number): Promise<UpstreamModel[]> {
  const url = new URL(OPENAI_URL)
  url.searchParams.set("limit", String(limit))

  const payload = await requestJson<OpenAiModelPayload & { has_more?: boolean }>(url.toString(), {
    headers: { Authorization: `Bearer ${apiKey}` },
  })

  if (payload.has_more) {
    // @todo nira - 2026.11.14 : OpenAI's /v1/models started reporting has_more but
    // publishes no cursor documented for it. If it ever truncates, the missing ids
    // would silently disappear from category (b) — the worst failure mode for a
    // drift detector. Revisit when OpenAI documents the pagination contract.
    console.error(
      "   ⚠️  OpenAI reported has_more but no cursor is documented — the list may be truncated",
    )
  }

  return (payload.data ?? [])
    .map(normalizeOpenAi)
    .filter((model): model is UpstreamModel => model !== null)
}

// ============================================================================
// MATCHING
// ============================================================================

/**
 * Resolve one catalog model against the upstream list. Exact `modelString`
 * first (the id we actually send), then snapshot-insensitive (Anthropic serves
 * both `claude-sonnet-5` and `claude-sonnet-4-5-20250929`), then the logical
 * `modelId` as a last resort.
 */
export function matchUpstream(
  model: ModelDefinition,
  upstream: UpstreamModel[],
): { model: UpstreamModel; matchedBy: "modelString" | "snapshot" | "modelId" } | null {
  const exact = upstream.find((candidate) => candidate.id === model.modelString)
  if (exact) return { model: exact, matchedBy: "modelString" }

  const normalized = stripSnapshotSuffix(model.modelString)
  const snapshotMatches = upstream.filter(
    (candidate) => stripSnapshotSuffix(candidate.id) === normalized,
  )
  if (snapshotMatches.length > 0) {
    // prefer the undated alias so the report points at the durable id
    const preferred =
      snapshotMatches.find((candidate) => candidate.id === normalized) ?? snapshotMatches[0]
    return { model: preferred, matchedBy: "snapshot" }
  }

  const byModelId = upstream.find((candidate) => candidate.id === model.modelId)
  if (byModelId) return { model: byModelId, matchedBy: "modelId" }

  return null
}

// ============================================================================
// DIFFING
// ============================================================================

function diffContext(
  model: ModelDefinition,
  upstream: UpstreamModel,
): ContextDrift[] {
  const rows: ContextDrift[] = []
  const pairs: Array<[ContextDrift["field"], number, number | undefined]> = [
    ["context.maxTokens", model.context.maxTokens, upstream.maxInputTokens],
    ["context.maxOutputTokens", model.context.maxOutputTokens, upstream.maxOutputTokens],
  ]
  for (const [field, ours, theirs] of pairs) {
    if (typeof theirs !== "number") continue
    if (ours === theirs) continue
    rows.push({ modelId: model.modelId, modelString: model.modelString, upstreamId: upstream.id, field, ours, upstream: theirs })
  }
  return rows
}

function diffCapabilities(
  model: ModelDefinition,
  upstream: UpstreamModel,
): CapabilityDrift[] {
  const rows: CapabilityDrift[] = []
  const pairs: Array<[CapabilityDrift["field"], boolean | undefined, boolean | undefined]> = [
    ["capabilities.vision", model.capabilities.vision, upstream.vision],
    ["capabilities.thinking", model.capabilities.thinking, upstream.thinking],
  ]
  for (const [field, ours, theirs] of pairs) {
    // only compare what upstream actually states — never infer a `false`
    if (typeof theirs !== "boolean") continue
    if (ours === theirs) continue
    rows.push({ modelId: model.modelId, modelString: model.modelString, upstreamId: upstream.id, field, ours, upstream: theirs })
  }
  return rows
}

function lifecycleRow(
  model: ModelDefinition,
  upstream: UpstreamModel,
  now: Date,
  upcomingDays: number,
): LifecycleRow | null {
  const ourRetiresAt = toDateOnly(model.retiresAt)
  const warnings: string[] = []

  if (upstream.lifecycle && upstream.lifecycle !== "active" && model.status === "active") {
    warnings.push(`upstream ${upstream.lifecycle}, catalog active`)
  }
  if (upstream.retiresAt && !ourRetiresAt) {
    warnings.push("retiresAt missing in catalog")
  }
  if (upstream.retiresAt && ourRetiresAt && upstream.retiresAt !== ourRetiresAt) {
    warnings.push(`catalog retiresAt is ${ourRetiresAt}`)
  }
  const remaining = daysUntil(upstream.retiresAt, now)
  if (remaining !== null && remaining >= 0 && remaining <= upcomingDays) {
    warnings.push(`retires in ${remaining}d`)
  }
  // A retirement date already in the past is the loudest signal there is: the id
  // may still answer (served from a grace window) but it is on borrowed time.
  if (remaining !== null && remaining < 0) {
    warnings.push(`retires_at is in the past (${Math.abs(remaining)}d ago)`)
  }

  const nothingToSay =
    !upstream.lifecycle && !upstream.deprecatedAt && !upstream.retiresAt && !ourRetiresAt
  if (nothingToSay) return null

  return {
    modelId: model.modelId,
    modelString: model.modelString,
    upstreamId: upstream.id,
    oursStatus: model.status,
    lifecycle: upstream.lifecycle,
    deprecatedAt: upstream.deprecatedAt,
    retiresAt: upstream.retiresAt,
    ourRetiresAt,
    warnings,
  }
}

/** Fetch a single model by id. `null` = upstream does not know it (404). */
export type VerifyModel = (modelString: string) => Promise<UpstreamModel | null>

/**
 * GET /v1/models/{id}. Used only for catalog entries the list-based match could
 * not resolve: an alias may answer 200 while never appearing in the list, and a
 * 404 is the only honest proof that the id is gone. Paying N requests up front
 * would be wasteful — this runs on the exceptions only.
 */
export async function fetchOneModel(
  provider: ProviderKey,
  apiKey: string,
  modelString: string,
): Promise<UpstreamModel | null> {
  const base = provider === "anthropic" ? ANTHROPIC_URL : OPENAI_URL
  const headers: Record<string, string> =
    provider === "anthropic"
      ? { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_API_VERSION }
      : { Authorization: `Bearer ${apiKey}` }

  try {
    const url = `${base}/${encodeURIComponent(modelString)}`
    const raw = await requestJson<AnthropicRawModel & OpenAiRawModel>(url, { headers })
    const normalized =
      provider === "anthropic"
        ? normalizeAnthropic(raw)
        : normalizeOpenAi(raw)
    return normalized ? { ...normalized, id: normalized.id || modelString } : null
  } catch (error) {
    const status = (error as Error & { status?: number }).status
    if (status === 404) return null
    throw error
  }
}

// ============================================================================
// REPORT
// ============================================================================

export function buildReport(
  provider: ProviderKey,
  catalog: ModelDefinition[],
  upstream: UpstreamModel[],
  opts: { now?: Date; upcomingDays?: number; allUpstream?: boolean } = {},
): ProviderReport {
  const now = opts.now ?? new Date()
  const upcomingDays = opts.upcomingDays ?? DEFAULT_UPCOMING_DAYS
  const providerCatalog = catalog.filter((model) => model.provider === provider)

  const report: ProviderReport = {
    provider,
    catalogCount: providerCatalog.length,
    upstreamCount: upstream.length,
    onlyInCatalog: [],
    onlyUpstream: [],
    contextDrift: [],
    capabilityDrift: [],
    lifecycle: [],
    upcomingRetirements: [],
    ignoredNonChat: 0,
    notComparable: NOT_COMPARABLE[provider],
  }

  /** every upstream id the catalog already accounts for, in all its spellings */
  const covered = new Set<string>()

  for (const model of providerCatalog) {
    covered.add(model.modelString)
    covered.add(model.modelId)
    covered.add(stripSnapshotSuffix(model.modelString))

    const match = matchUpstream(model, upstream)
    if (!match) {
      report.onlyInCatalog.push({
        modelId: model.modelId,
        modelString: model.modelString,
        status: model.status,
      })
      continue
    }

    covered.add(match.model.id)
    covered.add(stripSnapshotSuffix(match.model.id))

    report.contextDrift.push(...diffContext(model, match.model))
    report.capabilityDrift.push(...diffCapabilities(model, match.model))

    const lifecycle = lifecycleRow(model, match.model, now, upcomingDays)
    if (lifecycle) report.lifecycle.push(lifecycle)
  }

  // (b) upstream ids we don't list, deduped dated/undated (prefer the undated alias)
  const candidates = new Map<string, UpstreamModel>()
  for (const model of upstream) {
    if (covered.has(model.id) || covered.has(stripSnapshotSuffix(model.id))) continue
    if (!opts.allUpstream && isNonChat(provider, model.id)) {
      report.ignoredNonChat++
      continue
    }
    const key = stripSnapshotSuffix(model.id)
    const existing = candidates.get(key)
    if (!existing || model.id === key) candidates.set(key, model)
  }

  report.onlyUpstream = [...candidates.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((model) => ({
      id: model.id,
      displayName: model.displayName,
      createdAt: toDateOnly(model.createdAt),
      lifecycle: model.lifecycle,
      retiresAt: model.retiresAt,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
      vision: model.vision,
      thinking: model.thinking,
      advice: adoptionAdvice(provider, model, now, upcomingDays),
    }))

  report.lifecycle.sort((left, right) => left.modelId.localeCompare(right.modelId))
  report.upcomingRetirements = report.lifecycle
    .filter((row) => {
      const remaining = daysUntil(row.retiresAt, now)
      return remaining !== null && remaining >= 0 && remaining <= upcomingDays
    })
    .sort((left, right) => (left.retiresAt ?? "").localeCompare(right.retiresAt ?? ""))

  return report
}

/**
 * Second pass over category (a): a model the list-based match could not resolve
 * is not necessarily gone — an undated alias can answer 200 while never being
 * listed. Ask upstream directly before calling it missing, and keep everything
 * that comes back (lifecycle included) so the deprecation still surfaces.
 */
export async function verifyOnlyInCatalog(
  provider: ProviderKey,
  catalog: ModelDefinition[],
  report: ProviderReport,
  verify: VerifyModel,
  opts: { now?: Date; upcomingDays?: number } = {},
): Promise<ProviderReport> {
  if (report.onlyInCatalog.length === 0) return report

  const now = opts.now ?? new Date()
  const upcomingDays = opts.upcomingDays ?? DEFAULT_UPCOMING_DAYS
  const stillMissing: OnlyInCatalogRow[] = []

  for (const row of report.onlyInCatalog) {
    const model = catalog.find(
      (candidate) => candidate.provider === provider && candidate.modelId === row.modelId,
    )
    if (!model) {
      stillMissing.push(row)
      continue
    }

    let resolved: UpstreamModel | null
    try {
      resolved = await verify(row.modelString)
    } catch (error) {
      console.error(
        `   ⚠️  Could not verify ${row.modelString} upstream, treating it as unmatched: ${(error as Error).message}`,
      )
      resolved = null
    }

    if (!resolved) {
      stillMissing.push(row)
      continue
    }

    console.log(`   ℹ️  ${row.modelString} is not listed but resolves upstream as ${resolved.id}`)
    report.contextDrift.push(...diffContext(model, resolved))
    report.capabilityDrift.push(...diffCapabilities(model, resolved))
    const lifecycle = lifecycleRow(model, resolved, now, upcomingDays)
    if (lifecycle) report.lifecycle.push(lifecycle)
  }

  report.onlyInCatalog = stillMissing
  report.lifecycle.sort((left, right) => left.modelId.localeCompare(right.modelId))
  report.upcomingRetirements = report.lifecycle
    .filter((row) => {
      const remaining = daysUntil(row.retiresAt, now)
      return remaining !== null && remaining >= 0 && remaining <= upcomingDays
    })
    .sort((left, right) => (left.retiresAt ?? "").localeCompare(right.retiresAt ?? ""))

  return report
}

// ============================================================================
// RENDERING
// ============================================================================

const MAX_CELL_WIDTH = 46

function truncateCell(value: string): string {
  const flat = value.replace(/\s+/g, " ").trim()
  return flat.length > MAX_CELL_WIDTH ? `${flat.slice(0, MAX_CELL_WIDTH - 1)}…` : flat
}

/** Minimal column-aligned ASCII table (no deps, safe in any terminal). */
export function renderTable(headers: string[], rows: string[][]): string[] {
  const cells = rows.map((row) => row.map((cell) => truncateCell(String(cell ?? ""))))
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...cells.map((row) => (row[index] ?? "").length)),
  )
  const format = (row: string[]) =>
    row
      .map((cell, index) => (cell ?? "").padEnd(widths[index]))
      .join("  ")
      .trimEnd()
  return [format(headers), widths.map((width) => "-".repeat(width)).join("  "), ...cells.map(format)]
}

function printProviderReport(report: ProviderReport, now: Date, upcomingDays: number): void {
  console.log(`\n${"=".repeat(78)}`)
  console.log(` ${report.provider.toUpperCase()} — upstream ${report.upstreamCount} models · catalog ${report.catalogCount}`)
  console.log("=".repeat(78))

  console.log(
    `\n(a) In the catalog but NOT upstream (${report.onlyInCatalog.length}):`,
  )
  if (report.onlyInCatalog.length === 0) {
    console.log("    (none — every catalog entry resolves upstream)")
  } else {
    for (const line of renderTable(
      ["modelId", "modelString", "status"],
      report.onlyInCatalog.map((row) => [row.modelId, row.modelString, row.status]),
    )) {
      console.log(`    ${line}`)
    }
  }

  console.log(`\n(b) Upstream but NOT in the catalog (${report.onlyUpstream.length}):`)
  if (report.onlyUpstream.length === 0) {
    console.log("    (none)")
  } else {
    for (const line of renderTable(
      ["upstream id", "name", "created", "lifecycle", "retires", "ctx", "out", "vision", "think"],
      report.onlyUpstream.map((row) => [
        row.advice ? `${row.id} ⚠` : row.id,
        row.displayName ?? "—",
        row.createdAt ?? "—",
        row.lifecycle ?? "—",
        row.retiresAt ?? "—",
        formatNumber(row.maxInputTokens),
        formatNumber(row.maxOutputTokens),
        formatFlag(row.vision),
        formatFlag(row.thinking),
      ]),
    )) {
      console.log(`    ${line}`)
    }
    // The list stays complete — the advice only saves the reader from redoing the triage.
    const advised = report.onlyUpstream.filter((row) => row.advice)
    if (advised.length > 0) {
      console.log("\n    ⚠ not straightforward catalog additions:")
      for (const row of advised) console.log(`      ${row.id} — ${row.advice}`)
    }
  }
  if (report.ignoredNonChat > 0) {
    console.log(
      `    ℹ️  ${report.ignoredNonChat} non-chat ids ignored (embeddings/tts/image/realtime…) — use --all-upstream to list them`,
    )
  }

  console.log(`\n(c) Context limits differ (${report.contextDrift.length}):`)
  if (report.contextDrift.length === 0) {
    console.log("    (none comparable in common)")
  } else {
    for (const line of renderTable(
      ["modelId", "field", "ours", "upstream"],
      report.contextDrift.map((row) => [
        row.modelId,
        row.field,
        formatNumber(row.ours),
        `${formatNumber(row.upstream)} (${row.upstreamId})`,
      ]),
    )) {
      console.log(`    ${line}`)
    }
  }

  console.log(`\n(d) Capabilities differ (${report.capabilityDrift.length}):`)
  if (report.capabilityDrift.length === 0) {
    console.log("    (none)")
  } else {
    for (const line of renderTable(
      ["modelId", "field", "ours", "upstream"],
      report.capabilityDrift.map((row) => [
        row.modelId,
        row.field,
        formatFlag(row.ours),
        `${formatFlag(row.upstream)} (${row.upstreamId})`,
      ]),
    )) {
      console.log(`    ${line}`)
    }
  }

  console.log(`\nLifecycle / deprecation as upstream states it (${report.lifecycle.length}):`)
  if (report.lifecycle.length === 0) {
    console.log("    (upstream publishes no lifecycle data)")
  } else {
    for (const line of renderTable(
      ["modelId", "our status", "upstream lifecycle", "deprecated_at", "retires_at", "note"],
      report.lifecycle.map((row) => [
        row.modelId,
        row.oursStatus,
        row.lifecycle ?? "—",
        row.deprecatedAt ?? "—",
        row.retiresAt ?? "—",
        row.warnings.join("; ") || "—",
      ]),
    )) {
      console.log(`    ${line}`)
    }
    // `our status` and `upstream lifecycle` are deliberately two columns: "we
    // disabled it" and "upstream deprecated it" are different axes, and merging
    // them is how a real deprecation gets mistaken for a decision of ours.
    console.log(
      "    (our status = our decision · upstream lifecycle = what the provider says)",
    )
  }

  console.log(`\nRetirements within ${upcomingDays} days (${report.upcomingRetirements.length}):`)
  if (report.upcomingRetirements.length === 0) {
    console.log("    (none)")
  } else {
    for (const line of renderTable(
      ["modelId", "upstream id", "retires_at", "days left", "ours"],
      report.upcomingRetirements.map((row) => [
        row.modelId,
        row.upstreamId,
        row.retiresAt ?? "—",
        String(daysUntil(row.retiresAt, now) ?? "—"),
        row.oursStatus,
      ]),
    )) {
      console.log(`    ${line}`)
    }
  }

  // Past-due retirements are listed on their own: the id may still answer from a
  // grace window, which is exactly why silence here would be dangerous.
  const pastDue = report.lifecycle.filter((row) => {
    const remaining = daysUntil(row.retiresAt, now)
    return remaining !== null && remaining < 0
  })
  if (pastDue.length > 0) {
    console.log(`\n⚠️  ALREADY PAST their upstream retirement date (${pastDue.length}):`)
    for (const line of renderTable(
      ["modelId", "upstream id", "retires_at", "days ago", "ours"],
      pastDue.map((row) => [
        row.modelId,
        row.upstreamId,
        row.retiresAt ?? "—",
        String(Math.abs(daysUntil(row.retiresAt, now) ?? 0)),
        row.oursStatus,
      ]),
    )) {
      console.log(`    ${line}`)
    }
  }

  console.log("\nNot comparable (upstream does not publish it — left as is, not guessed):")
  for (const entry of report.notComparable) console.log(`    · ${entry}`)
}

function countFindings(report: ProviderReport): number {
  return (
    report.onlyInCatalog.length +
    report.onlyUpstream.length +
    report.contextDrift.length +
    report.capabilityDrift.length +
    report.lifecycle.filter((row) => row.warnings.length > 0).length
  )
}

// ============================================================================
// MAIN
// ============================================================================

function readApiKey(provider: ProviderKey): string {
  const secret = secrets.system(provider) as { apiKey?: string } | undefined
  const path = join(__dirname_local, "../../../../.secrets", "system", `${provider}.json`)
  if (!secret) {
    throw new CredentialError(`Cannot read the '${provider}' credential — expected ${path}`)
  }
  if (!secret.apiKey || typeof secret.apiKey !== "string") {
    throw new CredentialError(`The '${provider}' credential has no apiKey — check ${path}`)
  }
  return secret.apiKey
}

async function loadProviderModels(provider: ProviderKey, limit: number): Promise<FetchOutcome> {
  let apiKey: string
  try {
    apiKey = readApiKey(provider)
  } catch (error) {
    if (error instanceof CredentialError) {
      return { provider, models: [], failure: { kind: "credential", message: error.message } }
    }
    throw error
  }

  try {
    const models =
      provider === "anthropic"
        ? await fetchAnthropicModels(apiKey, limit)
        : await fetchOpenAiModels(apiKey, limit)
    return { provider, models, apiKey }
  } catch (error) {
    const status = (error as Error & { status?: number }).status
    // 401/403 is a credential problem, not a transient outage — those exit 1.
    const kind = status === 401 || status === 403 ? "credential" : status ? "http" : "network"
    return { provider, models: [], failure: { kind, message: (error as Error).message } }
  }
}

async function main(): Promise<number> {
  const opts = parseArgs(process.argv.slice(2))
  const now = new Date()

  const secretsPath = join(__dirname_local, "../../../../.secrets")
  ;(secrets as any).basePath = secretsPath
  // JSON mode must emit nothing but JSON on stdout: the secrets manager logs one
  // line per file it loads, so stdout is muted for the duration of load().
  const stdoutWrite = console.log
  if (opts.json) console.log = () => {}
  try {
    await secrets.load()
  } finally {
    console.log = stdoutWrite
  }
  if (!opts.json) {
    console.log("\n(secrets-manager logs the files it loads above — no secret values are printed)\n")
  }

  const outcomes: FetchOutcome[] = []
  for (const provider of opts.providers) {
    outcomes.push(await loadProviderModels(provider, opts.limit))
  }

  const reports: ProviderReport[] = []
  for (const outcome of outcomes) {
    if (outcome.failure) {
      console.error(`\n✗ ${outcome.provider}: ${outcome.failure.message}`)
      continue
    }
    const report = buildReport(outcome.provider, MODEL_DEFINITIONS, outcome.models, {
      now,
      upcomingDays: opts.upcomingDays,
      allUpstream: opts.allUpstream,
    })
    // Only unmatched entries cost an extra request — an alias may resolve without
    // ever being listed, and 404 is the only honest proof it is gone.
    if (outcome.apiKey && report.onlyInCatalog.length > 0) {
      await verifyOnlyInCatalog(
        outcome.provider,
        MODEL_DEFINITIONS,
        report,
        (modelString) => fetchOneModel(outcome.provider, outcome.apiKey as string, modelString),
        { now, upcomingDays: opts.upcomingDays },
      )
    }
    reports.push(report)
  }

  if (opts.json) {
    console.log(JSON.stringify({ checkedAt: now.toISOString(), reports }, null, 2))
  } else {
    for (const report of reports) printProviderReport(report, now, opts.upcomingDays)
  }

  const credentialFailures = outcomes.filter((outcome) => outcome.failure?.kind === "credential")
  const otherFailures = outcomes.filter(
    (outcome) => outcome.failure && outcome.failure.kind !== "credential",
  )

  if (!opts.json) {
    console.log(`\n${"=".repeat(78)}`)
    console.log(" SUMMARY")
    console.log("=".repeat(78))
    for (const report of reports) {
      const findings = countFindings(report)
      const verdict =
        findings === 0 ? "in sync" : `${findings} difference${findings === 1 ? "" : "s"}`
      console.log(` ${report.provider.padEnd(10)} ${verdict}`)
    }
    for (const outcome of otherFailures) {
      console.log(` ${outcome.provider.padEnd(10)} NOT CHECKED — ${outcome.failure?.message}`)
    }
    for (const outcome of credentialFailures) {
      console.log(` ${outcome.provider.padEnd(10)} CREDENTIAL ERROR — ${outcome.failure?.message}`)
    }
    const total = reports.reduce((sum, report) => sum + countFindings(report), 0)
    const clean =
      total === 0 && otherFailures.length === 0 && credentialFailures.length === 0
    console.log(
      clean
        ? "\n✅ Catalog matches the live provider catalogs.\n"
        : "\n⚠️  Differences above are advisory — this script never edits the catalog.\n" +
            "    Apply them by hand in packages/backend/src/models/providers/*.ts, then run sync-models.\n",
    )
  }

  if (credentialFailures.length > 0) return 1
  return 0
}

// Note: import.meta.main doesn't work with tsx on Node < 21 (undefined there —
// Bun and Node >= 21 define it), so we check if this is the main module too.
const isMain = import.meta.url === `file://${process.argv[1]}` || import.meta.main
if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error)
      process.exit(2)
    })
}

export { main, PROVIDERS }
