/**
 * Sync MCAs Script
 *
 * Reads manifest.json files from the mcas/ directory and syncs them
 * with the mca_catalog collection in MongoDB.
 *
 * Usage:
 *   npx tsx src/scripts/sync-mcas.ts [--dry-run]
 *
 * Options:
 *   --dry-run    Show what would be synced without making changes
 */

import {
  formatValidationResult,
  isOfferedInEdition,
  type MCAManifest,
  normalizeDependencies,
  TEROS_EDITION,
  type TerosEdition,
  validateMCAManifest,
} from "@teros/shared"
import { syncEventArtifactTypes } from '../services/event-artifact-types'
import { catalogDependencies } from '../services/app-dependencies'
import { existsSync, readFileSync, statSync } from "fs"
import { readdir, readFile } from "fs/promises"
import * as fs from 'fs'
import * as path from 'path'
import { type Db, MongoClient } from "mongodb"
import { dirname, join } from "path"
import { PNG } from "pngjs"
import {
  derivePermissions,
  extractAccentColors,
  humanizeToolDescription,
  toolGroup,
} from "../lib/mca-presentation"
import { fileURLToPath } from "url"
import { config } from "../config"
import { instanceEnabledMcas } from "../lib/instance-enabled-mcas"
import { applyMcaIdRenames } from "../migrations/20261104_001_rename_browser_mca"
import { applyThirdPartyMcaRenames } from "../migrations/20261130_001_rename_third_party_mcas"
import "../config"
import { resolveMongoTarget } from "../db/mongo-target"
import { secrets } from "../secrets/secrets-manager"
import { McaService } from "../services/mca-service"
import type { McpCatalogEntry } from "../types/database"
import { getMcaStaticUrl } from "../utils/static-url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// Path to MCAs directory (relative to teros-v2 root)
const MCAS_DIR = join(__dirname, "../../../../mcas")

// ============================================================================
// ICON VALIDATION
// Mirrors the rules in scripts/validate-icons.ts — kept here so validation is
// mandatory in the sync path even when the standalone script is not run.
// Constants must stay in sync with scripts/validate-icons.ts.
// ============================================================================

const ICON_MIN_DIMENSION = 256 // px
const ICON_MAX_FILE_SIZE = 150 * 1024 // 150 KB
const ICON_MIN_FILE_SIZE = 5 * 1024 // < 5 KB → suspiciously small / placeholder
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ICON_MIN_VARIANCE = 20 // solid-color placeholder threshold

function isPngBuffer(buf: Buffer): boolean {
  return buf.length >= 8 && PNG_MAGIC.every((byte, i) => buf[i] === byte)
}

/** Sample pixel variance to detect solid-color placeholders. */
function computePixelVariance(png: PNG): number {
  const data = png.data
  const totalPixels = png.width * png.height
  const step = 16
  let sumR = 0,
    sumG = 0,
    sumB = 0,
    count = 0

  for (let i = 0; i < totalPixels; i += step) {
    const o = i * 4
    sumR += data[o]
    sumG += data[o + 1]
    sumB += data[o + 2]
    count++
  }
  if (count === 0) return 0
  const mR = sumR / count,
    mG = sumG / count,
    mB = sumB / count
  let vR = 0,
    vG = 0,
    vB = 0
  for (let i = 0; i < totalPixels; i += step) {
    const o = i * 4
    vR += (data[o] - mR) ** 2
    vG += (data[o + 1] - mG) ** 2
    vB += (data[o + 2] - mB) ** 2
  }
  return (vR + vG + vB) / (3 * count)
}

/**
 * Validate the icon file for an MCA and, in the same read, extract the brand
 * accent colours used for the hero gradient (TER-538). Returns both so the PNG
 * is decoded only once. `errors` empty means valid; `accentColors` empty means
 * monochrome/unreadable (the client falls back to the accent).
 * Mirrors validateMcaIcon() in scripts/validate-icons.ts.
 */
function validateIcon(mcaId: string, iconField: string): { errors: string[]; accentColors: string[] } {
  const errors: string[] = []

  // Resolve path — try static/ first (documented convention), then MCA root
  const mcaDir = join(MCAS_DIR, mcaId)
  const iconPath =
    [join(mcaDir, "static", iconField), join(mcaDir, iconField)].find((p) => existsSync(p)) ?? null

  if (!iconPath) {
    return {
      errors: [`icon file not found: "${iconField}" (tried static/${iconField} and ${iconField})`],
      accentColors: [],
    }
  }

  const fileSizeBytes = statSync(iconPath).size

  if (fileSizeBytes < ICON_MIN_FILE_SIZE) {
    errors.push(
      `icon file too small: ${fileSizeBytes} bytes (< ${ICON_MIN_FILE_SIZE} bytes) — likely a placeholder`,
    )
  }
  if (fileSizeBytes > ICON_MAX_FILE_SIZE) {
    errors.push(
      `icon file too large: ${Math.round(fileSizeBytes / 1024)} KB (max ${ICON_MAX_FILE_SIZE / 1024} KB)`,
    )
  }

  const buf = readFileSync(iconPath)

  if (!isPngBuffer(buf)) {
    errors.push("icon is not a valid PNG file (wrong magic bytes)")
    return { errors, accentColors: [] }
  }

  let png: PNG
  try {
    png = PNG.sync.read(buf)
  } catch (err: any) {
    errors.push(`icon PNG decode failed: ${err.message}`)
    return { errors, accentColors: [] }
  }

  // Extract brand accent colours from the decoded PNG (single read).
  const accentColors = extractAccentColors(png)

  const { width, height } = png

  if (width !== height) {
    errors.push(`icon is not square: ${width}×${height} px — width must equal height`)
  }

  const minDim = Math.min(width, height)
  if (minDim < ICON_MIN_DIMENSION) {
    errors.push(
      `icon too small: ${width}×${height} px (minimum ${ICON_MIN_DIMENSION}×${ICON_MIN_DIMENSION} px)`,
    )
  }

  // Placeholder detection — only for small files (large files are unlikely to be solid fills)
  if (fileSizeBytes < ICON_MIN_FILE_SIZE * 2) {
    const variance = computePixelVariance(png)
    if (variance < ICON_MIN_VARIANCE) {
      errors.push(
        `icon appears to be a placeholder: near-uniform pixel content (variance=${variance.toFixed(1)}, threshold=${ICON_MIN_VARIANCE}) — solid-color fills are not acceptable`,
      )
    }
  }

  return { errors, accentColors }
}

/**
 * Tools.json schema (auto-generated by generate-mca-tools.ts)
 */
interface ToolsJson {
  $schema?: string
  mcaId: string
  tools: Array<{
    name: string
    description: string
    inputSchema: any
    /** Author-curated catalog presentation (TER-538); falls back to heuristic. */
    annotations?: { summary?: string; group?: string }
  }>
}

/**
 * Build the full icon URL from manifest icon field
 *
 * If icon is a relative path (e.g., 'icon.svg'), it's treated as an MCA static asset
 * If icon is already a full URL (starts with http), it's used as-is
 */
function buildIconUrl(mcaId: string, icon?: string): string | undefined {
  if (!icon) return undefined

  // If already a full URL, use as-is
  if (icon.startsWith("http://") || icon.startsWith("https://")) {
    return icon
  }

  // Otherwise, treat as relative path within MCA's static folder
  return getMcaStaticUrl(mcaId, icon)
}

/**
 * Extract auth configuration from layers for database storage
 */
function extractAuthConfig(manifest: MCAManifest): McpCatalogEntry["auth"] {
  const auth = manifest.layers.auth
  if (auth === false) return undefined

  if (auth.type === "oauth2") {
    return {
      type: "oauth2",
      provider: auth.provider,
      authorizeUrl: auth.authorizeUrl,
      tokenUrl: auth.tokenUrl,
      scopes: auth.scopes,
      ...(auth.optionalScopes && auth.optionalScopes.length > 0 ? { optionalScopes: auth.optionalScopes } : {}),
      ...(auth.scopeSeparator ? { scopeSeparator: auth.scopeSeparator } : {}),
      pkce: auth.pkce,
      ...(auth.extraFields && auth.extraFields.length > 0 ? { extraFields: auth.extraFields } : {}),
    }
  }

  if (auth.type === "api-key") {
    return { type: "apikey" }
  }

  if (auth.type === "agent") {
    return {
      type: "agent",
      ...(auth.instructions ? { instructions: auth.instructions } : {}),
    }
  }

  if (auth.type === "github-app") {
    return {
      type: "github-app",
      provider: auth.provider,
      appSlug: auth.appSlug,
      permissions: auth.permissions,
      events: auth.events,
      ...(auth.userOAuth ? { userOAuth: true } : {}),
      ...(auth.tokenUrl ? { tokenUrl: auth.tokenUrl } : {}),
    }
  }

  return undefined
}

/**
 * Extract secrets from layers for database storage
 */
function extractSecrets(manifest: MCAManifest): {
  systemSecrets: string[];
  userSecrets: string[];
  systemSecretsAny?: string[][];
  userSecretsOptional?: boolean;
  userSecretsRequired?: string[];
} {
  const auth = manifest.layers.auth
  if (auth === false) {
    return { systemSecrets: [], userSecrets: [] }
  }
  return {
    systemSecrets: auth.systemSecrets || [],
    userSecrets: auth.userSecrets || [],
    // Alternative groups + override semantics (api-key only, validated by
    // the manifest schema): only persisted when declared, so existing
    // catalog entries are byte-identical after re-sync.
    ...(auth.type === "api-key" && auth.systemSecretsAny && auth.systemSecretsAny.length > 0
      ? { systemSecretsAny: auth.systemSecretsAny }
      : {}),
    ...(auth.type === "api-key" && auth.userSecretsOptional === false
      ? { userSecretsOptional: false }
      : {}),
    ...(auth.type === "api-key" && auth.userSecretsRequired && auth.userSecretsRequired.length > 0
      ? { userSecretsRequired: auth.userSecretsRequired }
      : {}),
  }
}

/**
 * Load i18n files from mcas/<mca-id>/i18n/*.json.
 * Returns a map of locale → translation object.
 * The en.json is always present (generated by generate-mca-i18n.ts).
 * Other locales (es, ko, …) are optional and human/LLM-authored.
 */
function loadMcaI18n(mcaDir: string): Record<string, any> | undefined {
  const i18nDir = path.join(mcaDir, 'i18n')
  if (!fs.existsSync(i18nDir)) return undefined

  const result: Record<string, any> = {}
  const files = fs.readdirSync(i18nDir).filter(f => f.endsWith('.json'))

  for (const file of files) {
    const locale = file.replace('.json', '')
    try {
      const content = fs.readFileSync(path.join(i18nDir, file), 'utf-8')
      result[locale] = JSON.parse(content)
    } catch (e) {
      console.warn(`  ⚠ Could not parse i18n/${file} for ${mcaDir}`)
    }
  }

  return Object.keys(result).length > 0 ? result : undefined
}

/**
 * Convert manifest to catalog entry
 */
/**
 * Load the MCA's event declarations. events.json (v1.4.4) is the preferred
 * source when present — it carries the full declaration including the
 * declarative `filters` block the unified _subscribe tools validate against.
 * Falls back to the manifest `events` array (no filters) for MCAs that have
 * not migrated yet. Same pattern as tools.json: split from the manifest when
 * the declaration grows.
 */
function loadDeclaredEvents(mcaDir: string, manifest: MCAManifest): NonNullable<McpCatalogEntry["events"]> {
  const eventsJsonPath = join(MCAS_DIR, mcaDir, "events.json")
  try {
    if (existsSync(eventsJsonPath)) {
      const raw = JSON.parse(readFileSync(eventsJsonPath, "utf-8"))
      const events = Array.isArray(raw?.events) ? raw.events : []
      if (events.length > 0 || Array.isArray(manifest.events)) {
        return events
      }
    }
  } catch (err) {
    console.warn(`  ⚠️  WARNING: ${mcaDir}: invalid events.json — falling back to manifest.events`, err)
  }
  return manifest.events ?? []
}

/**
 * Whether a catalog entry was written by the backend's Station discovery
 * (`runtime.transport: 'agent-apps'`), not from an MCA manifest.
 *
 * @spec AASTN-REQ-18
 */
export function isStationCatalogEntry(entry: { runtime?: unknown }): boolean {
  const runtime = entry.runtime as { transport?: unknown } | undefined
  return runtime?.transport === "agent-apps"
}

export { instanceEnabledMcas }

export function manifestToCatalogEntry(
  manifest: MCAManifest,
  mcaDir: string,
  tools: string[],
  toolsDetailed: Array<{ name: string; description: string; group?: string }>,
  accentColors: string[],
  mcaI18n?: Record<string, any>,
  edition: TerosEdition = TEROS_EDITION,
  enabledHere: ReadonlySet<string> = instanceEnabledMcas(),
): McpCatalogEntry {
  const now = new Date().toISOString()

  // Determine command based on entrypoint
  const entrypoint = manifest.entrypoint
  let command = "tsx"
  let args = [entrypoint]

  // If entrypoint is a .js file, use node directly
  if (entrypoint.endsWith(".js")) {
    command = "node"
    args = [entrypoint]
  }

  // Availability from manifest (now required)
  const availability = {
    // An MCA limited to other editions is stored disabled here (CADM-REQ-1).
    enabled:
      enabledHere.has(manifest.id) ||
      (manifest.availability.enabled && isOfferedInEdition(manifest.availability.editions, edition)),
    multi: manifest.availability.multi,
    system: manifest.availability.system,
    hidden: manifest.availability.hidden ?? false,
    // System-capability default (v1.4.4): default ON unless the manifest
    // explicitly opts out (power capabilities: terminal, filesystem,
    // browser, ui). Absent = true, so existing manifests are unaffected.
    defaultEnabled: manifest.availability.defaultEnabled ?? true,
    role: manifest.availability.role,
  }

  // Extract auth and secrets from layers
  const { systemSecrets, userSecrets, systemSecretsAny, userSecretsOptional, userSecretsRequired } = extractSecrets(manifest)
  const auth = extractAuthConfig(manifest)

  return {
    mcaId: manifest.id,
    name: manifest.name,
    description: manifest.description,
    execution: {
      command,
      args,
      cwd: mcaDir, // Directory name (e.g., 'mca.teros.bash')
    },
    availability,
    // Auth configuration extracted from layers
    systemSecrets,
    userSecrets,
    ...(systemSecretsAny ? { systemSecretsAny } : {}),
    ...(userSecretsOptional === false ? { userSecretsOptional: false } : {}),
    ...(userSecretsRequired ? { userSecretsRequired } : {}),
    auth,
    // Legacy schemas (deprecated)
    secretsSchema: undefined,
    authSchema: undefined,
    tools,
    toolsDetailed,
    // Presentation derived once at sync (TER-538): brand colours from the icon
    // for the hero gradient, and runtime permissions for the detail view.
    accentColors,
    permissions: derivePermissions(manifest.runtime),
    category: manifest.category,
    icon: buildIconUrl(manifest.id, manifest.icon),
    color: manifest.color,
    // Catalog presentation fields (TER-524) — propagated for the detail view.
    version: manifest.version,
    author: manifest.author,
    keywords: manifest.keywords,
    // Event catalog (topics the MCA emits) — served by app.list-event-topics.
    // events.json wins when present (full declaration incl. filters); manifest.events is the fallback.
    events: loadDeclaredEvents(mcaDir, manifest),
    // WS bridge allowlist (manifest `backend.actions`).
    backendActions: manifest.backend?.actions ?? [],
    // Context prehook (Phase 2 — app context in the prompt): declared in the
    // manifest, consumed by model-service when building the system prompt.
    ...(manifest.contextPrehook ? { contextPrehook: manifest.contextPrehook } : {}),
    // The app's own rules for its agents (MINS-REQ-1).
    ...(manifest.agentInstructions ? { agentInstructions: manifest.agentInstructions } : {}),
    // MCA streams (spec MCS-REQ-1): the relay refuses streams from MCAs without it.
    streams: manifest.layers?.streams === true,
    ...catalogDependencies(normalizeDependencies(manifest.dependencies)),
    image: manifest.image,
    backgroundImage: manifest.backgroundImage,
    tagline: manifest.tagline,
    screenshots: manifest.screenshots,
    changelog: manifest.changelog,
    verified: manifest.verified,
    homepage: manifest.homepage ?? manifest.author?.url,
    network: manifest.network,
    ...(manifest.onGrant ? { onGrant: manifest.onGrant } : {}),
    ...(manifest.installByDefault === true ? { installByDefault: true } : {}),
    runtime: manifest.runtime,
    i18n: mcaI18n,
    status: availability.enabled ? "active" : "disabled",
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * Read all MCA manifests from the mcas directory with validation
 */
/** An app folder the sync could not read, with why. @spec CADM-REQ-3 */
export interface RejectedMca {
  dir: string
  reasons: string[]
}

/** What a catalogue sync did. @spec CADM-REQ-3 */
export interface SyncMcasReport {
  added: string[]
  changed: string[]
  removed: string[]
  rejected: RejectedMca[]
}

type ManifestMap = Map<
  string,
  { manifest: MCAManifest; dir: string; tools: string[]; toolsDetailed: Array<{ name: string; description: string; group?: string }>; accentColors: string[] }
>

/**
 * Reads every app folder. `onInvalid: "exit"` (the boot sync and the CLI) stops the
 * process on an invalid manifest, as it always did; `"collect"` (a sync asked for from
 * a running backend) leaves the invalid folder out and returns why (CADM-REQ-3).
 */
async function readManifests(
  mcasDir: string = MCAS_DIR,
  onInvalid: "exit" | "collect" = "exit",
): Promise<{ manifests: ManifestMap; rejected: RejectedMca[] }> {
  const rejected: RejectedMca[] = []
  const manifests = new Map<
    string,
    { manifest: MCAManifest; dir: string; tools: string[]; toolsDetailed: Array<{ name: string; description: string; group?: string }>; accentColors: string[] }
  >()
  let hasErrors = false

  try {
    const entries = await readdir(mcasDir, { withFileTypes: true })

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!entry.name.startsWith("mca.")) continue

      const manifestPath = join(mcasDir, entry.name, "manifest.json")
      const toolsPath = join(mcasDir, entry.name, "tools.json")

      // A directory without manifest.json is not a syncable MCA (e.g. a
      // work-in-progress skeleton). Skip it instead of aborting the whole
      // all-or-nothing sync.
      if (!existsSync(manifestPath)) {
        console.warn(`  ⚠️  WARNING: ${entry.name} — no manifest.json, skipping (not a syncable MCA)`)
        continue
      }

      try {
        const content = await readFile(manifestPath, "utf-8")
        let data: unknown

        try {
          data = JSON.parse(content)
        } catch (parseErr) {
          console.error(`  ❌ ${entry.name}: Invalid JSON in manifest.json`)
          rejected.push({ dir: entry.name, reasons: ["manifest.json is not valid JSON"] })
          hasErrors = true
          continue
        }

        // Validate manifest against schema
        const validation = validateMCAManifest(data)

        if (!validation.valid) {
          console.error(formatValidationResult(entry.name, validation))
          rejected.push({ dir: entry.name, reasons: validation.errors.map((e) => `${e.path}: ${e.message}`) })
          hasErrors = true
          continue
        }

        const manifest = validation.manifest!

        // Show warnings but continue
        if (validation.warnings.length > 0) {
          console.warn(`  ⚠️  ${manifest.id}: ${validation.warnings.length} warning(s)`)
          validation.warnings.forEach((w) => {
            console.warn(`      - ${w.path}: ${w.message}`)
          })
        }

        // ── Icon validation (non-blocking warning) ───────────────────────────
        // Icon problems are surfaced as loud, actionable warnings but do NOT
        // block the sync.  The MCA is still written to the catalog so that
        // development and CI are not halted by a missing or placeholder icon.
        //
        // To enforce strict icon quality in a separate gate (e.g. pre-commit or
        // CI), run:  npx tsx scripts/validate-icons.ts
        let accentColors: string[] = []
        if (manifest.icon) {
          const { errors: iconErrors, accentColors: extracted } = validateIcon(entry.name, manifest.icon)
          accentColors = extracted
          if (iconErrors.length > 0) {
            console.warn(`\n  ⚠️  WARNING: ${entry.name} — icon validation failed (sync continues)`)
            iconErrors.forEach((e) => console.warn(`      [icon] ${e}`))
            console.warn(
              `      → Fix the icon at mcas/${entry.name}/static/${manifest.icon} and re-run sync.\n`,
            )
          }
        }

        // Read tools from tools.json. `tools` keeps names only (counts,
        // back-compat); `toolsDetailed` carries the *human* description + the
        // derived domain `group` the detail view renders. The agent-facing
        // description stays in tools.json — it is NOT regenerated here.
        let tools: string[] = []
        let toolsDetailed: Array<{ name: string; description: string; group?: string }> = []
        try {
          const toolsContent = await readFile(toolsPath, "utf-8")
          const toolsJson = JSON.parse(toolsContent) as ToolsJson
          tools = toolsJson.tools.map((t) => t.name)
          // Author-curated presentation (annotations.summary/group) wins; the
          // heuristic is only a fallback when the MCA hasn't declared it.
          toolsDetailed = toolsJson.tools.map((t) => ({
            name: t.name,
            description: t.annotations?.summary?.trim() || humanizeToolDescription(t.description ?? ""),
            group: t.annotations?.group?.trim() || toolGroup(t.name),
          }))
        } catch {
          if (manifest.layers.tools) {
            console.warn(`  ⚠ No tools.json for ${entry.name} (but layers.tools is true)`)
          }
        }

        manifests.set(manifest.id, { manifest, dir: entry.name, tools, toolsDetailed, accentColors })
        console.log(`  ✓ Valid: ${manifest.id} (${manifest.name}) - ${tools.length} tools`)
      } catch (err) {
        console.error(`  ❌ ${entry.name}: ${err instanceof Error ? err.message : "Unknown error"}`)
        rejected.push({ dir: entry.name, reasons: [err instanceof Error ? err.message : "Unknown error"] })
        hasErrors = true
      }
    }
  } catch (err) {
    console.error(`Error reading MCAs directory: ${err}`)
  }

  if (hasErrors && onInvalid === "exit") {
    console.error("\n❌ Some MCAs have validation errors. Fix them before syncing.")
    process.exit(1)
  }

  return { manifests, rejected }
}

/** Same value with keys sorted at every level and null/undefined fields left out. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== null && v !== undefined) out[key] = canonical(v)
    }
    return out
  }
  return value
}

/** Catalogue fields that say whether an entry changed between two syncs. */
function comparableEntry(entry: McpCatalogEntry): string {
  const { _id, createdAt, updatedAt, ...rest } = entry as McpCatalogEntry & { _id?: unknown }
  return JSON.stringify(canonical(rest))
}

/**
 * Sync manifests with database.
 *
 * `targetDb` syncs into an already-open database (the dev seed does this at
 * boot); without it the script opens its own client (MONGODB_URI /
 * MONGODB_DATABASE, else the `database` secret). Note readManifests exits the
 * process on an invalid manifest.
 */
async function syncMcas(
  dryRun: boolean = false,
  targetDb?: Db,
  options: { onInvalid?: "exit" | "collect"; mcasDir?: string } = {},
): Promise<SyncMcasReport | undefined> {
  const mcasDir = options.mcasDir ?? MCAS_DIR
  console.log("🔄 Syncing MCAs with database...\n")
  console.log(`MCAs directory: ${mcasDir}\n`)

  // Read all manifests
  console.log("📂 Reading manifests...")
  const { manifests, rejected } = await readManifests(mcasDir, options.onInvalid ?? "exit")
  console.log(`\nFound ${manifests.size} MCAs\n`)

  if (manifests.size === 0) {
    console.log("No MCAs found. Nothing to sync.")
    return { added: [], changed: [], removed: [], rejected }
  }

  let mongoClient: MongoClient | null = null
  let db: Db
  if (targetDb) {
    db = targetDb
  } else {
    // Load secrets and connect to MongoDB
    const secretsPath = join(__dirname, "../../../../.secrets")
    ;(secrets as any).basePath = secretsPath
    await secrets.load()

    const dbSecret = secrets.system("database") as { uri?: string; database?: string } | undefined
    const { uri: mongoUri, database: mongoDatabase } = resolveMongoTarget({
      envUri: process.env.MONGODB_URI,
      envDatabase: process.env.MONGODB_DATABASE,
      secretUri: dbSecret?.uri,
      secretDatabase: dbSecret?.database,
    })

    mongoClient = new MongoClient(mongoUri)
    await mongoClient.connect()
    db = mongoClient.db(mongoDatabase)
  }

  try {
    const catalogCollection = db.collection<McpCatalogEntry>("mca_catalog")

    // Get existing entries
    const existing = await catalogCollection.find({}).toArray()
    const existingMap = new Map(existing.map((e) => [e.mcaId, e]))

    console.log(`📊 Database has ${existing.length} existing entries\n`)

    // Determine changes - always force update for existing entries
    const toInsert: McpCatalogEntry[] = []
    const toUpdate: McpCatalogEntry[] = []
    const changed: string[] = []

    for (const [mcaId, { manifest, dir, tools, toolsDetailed, accentColors }] of manifests) {
      const catalogEntry = manifestToCatalogEntry(manifest, dir, tools, toolsDetailed, accentColors, loadMcaI18n(join(mcasDir, dir)))
      const existingEntry = existingMap.get(mcaId)

      if (!existingEntry) {
        toInsert.push(catalogEntry)
      } else {
        // Always update - preserve original createdAt timestamp
        catalogEntry.createdAt = existingEntry.createdAt
        catalogEntry.updatedAt = new Date().toISOString()
        if (comparableEntry(catalogEntry) !== comparableEntry(existingEntry)) changed.push(mcaId)
        toUpdate.push(catalogEntry)
      }
    }

    // MCA id renames (BRN-REQ-2): an app still carrying an old id would be
    // deleted below as an orphan — this script runs before the backend's
    // migrations at start. Idempotent; the migration applies the same list.
    await applyMcaIdRenames(db)
    // Same for the third-party MCAs that dropped the teros prefix (MPR-REQ-3).
    await applyThirdPartyMcaRenames(db)

    // Find entries in DB that no longer have manifests (orphans)
    const manifestIds = new Set(manifests.keys())
    // A folder that is there but could not be read is not an orphan: keep its entry
    // (and its installed apps) until it is fixed or removed.
    const rejectedDirs = new Set(rejected.map((r) => r.dir))
    // A Station app (an Agent App, e.g. a moved MCA's replacement) has no
    // manifest here: the backend's Station discovery writes its entry. It is
    // not an orphan, and neither are its installations and their grants.
    const stationAppIds = new Set(existing.filter(isStationCatalogEntry).map((e) => e.mcaId))
    const orphans = existing.filter(
      (e) => !manifestIds.has(e.mcaId) && !rejectedDirs.has(e.execution?.cwd ?? "") && !stationAppIds.has(e.mcaId),
    )

    // Report changes
    console.log("📋 Changes:")

    if (toInsert.length > 0) {
      console.log(`\n  New MCAs (${toInsert.length}):`)
      toInsert.forEach((e) => console.log(`    + ${e.mcaId} (${e.name})`))
    }

    if (toUpdate.length > 0) {
      console.log(`\n  Synced MCAs (${toUpdate.length}):`)
      toUpdate.forEach((e) => console.log(`    ~ ${e.mcaId} (${e.name})`))
    }

    if (orphans.length > 0) {
      console.log(`\n  🗑️  Orphaned catalog entries (no manifest found):`)
      orphans.forEach((e) => console.log(`    - ${e.mcaId} (${e.name})`))
    }

    // Apply changes
    if (dryRun) {
      console.log("\n🔍 DRY RUN - No changes applied\n")
    } else {
      console.log("\n💾 Applying changes...")

      // Insert new entries
      if (toInsert.length > 0) {
        await catalogCollection.insertMany(toInsert)
        console.log(`  Inserted ${toInsert.length} new entries`)
      }

      // Update existing entries
      for (const entry of toUpdate) {
        await catalogCollection.updateOne(
          { mcaId: entry.mcaId },
          // Rules the manifest no longer has do not stay in the catalog (MINS-REQ-1).
          { $set: entry, ...(entry.agentInstructions ? {} : { $unset: { agentInstructions: "" } }) },
        )
      }

      // Event-catalog guard (2026-10-30): a manifest that declares `events`
      // must produce a catalog entry that still carries them. A stale
      // @teros/shared dist (the script resolves it to dist/, whose zod schema
      // may predate the `events` field) silently strips the key and the $set
      // above would WIPE the catalog's events — exactly what happened to
      // mca.teros.todo-list on 2026-10-30. Fail the sync instead: rebuild
      // packages/shared (pnpm build) and re-run.
      for (const [mcaId, { manifest }] of manifests) {
        const declared = (manifest as { events?: unknown[] }).events
        if (!Array.isArray(declared) || declared.length === 0) continue
        const entry = toUpdate.find((e) => e.mcaId === mcaId) ?? toInsert.find((e) => e.mcaId === mcaId)
        const produced = (entry as { events?: unknown[] } | undefined)?.events
        if (!Array.isArray(produced) || produced.length !== declared.length) {
          console.error(
            `  ❌ ${mcaId}: manifest declares ${declared.length} events but the catalog entry carries ${Array.isArray(produced) ? produced.length : 0}. ` +
              'The @teros/shared build this script resolved is stale (its manifest schema strips the events field). ' +
              'Rebuild packages/shared and re-run sync-mcas — continuing would wipe the event catalog.',
          )
          process.exitCode = 1
          return undefined
        }
      }
      if (toUpdate.length > 0) {
        console.log(`  Updated ${toUpdate.length} entries`)
      }

      // Delete orphaned catalog entries (mcaId no longer has a manifest)
      if (orphans.length > 0) {
        const orphanIds = orphans.map((e) => e.mcaId)
        await catalogCollection.deleteMany({ mcaId: { $in: orphanIds } })
        console.log(`  Deleted ${orphans.length} orphaned catalog entries`)
      }

      // Event topics → global artifact types (docs/specs/tasks/artifacts.md)
      const eventTypes = await syncEventArtifactTypes(db)
      console.log(`  Event artifact types: ${eventTypes}`)

      console.log("\n✅ Sync complete!\n")

      // Delete orphaned apps (apps whose mcaId no longer exists in the active catalog)
      console.log("🧹 Checking for orphaned installed apps...")
      const mcaService = new McaService(db)
      const activeMcaIds = new Set([
        ...manifests.keys(),
        ...existing.filter((e) => rejectedDirs.has(e.execution?.cwd ?? "")).map((e) => e.mcaId),
        ...stationAppIds,
      ])
      const { deleted } = await mcaService.deleteOrphanedApps(activeMcaIds)

      if (deleted.length > 0) {
        console.log(`  🗑️  Deleted ${deleted.length} orphaned apps:`)
        deleted.forEach((a) => console.log(`    - ${a.appId} (${a.mcaId} / ${a.name})`))
      } else {
        console.log("  No orphaned apps found")
      }
    }

    // Summary
    console.log("\n📊 Summary:")
    console.log(`  Total MCAs in filesystem: ${manifests.size}`)
    console.log(`  Total entries in database: ${existing.length + toInsert.length}`)
    console.log(`  Inserted: ${toInsert.length}`)
    console.log(`  Synced: ${toUpdate.length}`)
    if (orphans.length > 0) {
      console.log(`  Deleted from catalog: ${orphans.length} orphaned entries`)
    }
    return {
      added: toInsert.map((e) => e.mcaId),
      changed,
      removed: orphans.map((e) => e.mcaId),
      rejected,
    }
  } catch (error) {
    console.error("Error syncing MCAs:", error)
    throw error
  } finally {
    await mongoClient?.close()
  }
}

// Run if called directly
// Note: import.meta.main doesn't work with tsx, so we check if this is the main module
const isMain = import.meta.url === `file://${process.argv[1]}` || import.meta.main
if (isMain) {
  const args = process.argv.slice(2)
  const dryRun = args.includes("--dry-run")

  syncMcas(dryRun)
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
}

export { syncMcas }
