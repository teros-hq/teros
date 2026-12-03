/**
 * Pure rules of community updates: what the get.teros.ai manifest offers, when a version is
 * available, and how the switches resolve. No I/O.
 *
 * @spec UPD-REQ-3 UPD-REQ-6 UPD-REQ-9 UPD-REQ-14 UPD-REQ-36
 */

/**
 * What the manifest offers this install: the stable channel's version and details, and the
 * manifest's check interval. This is what is stored after a successful read.
 * @spec UPD-REQ-36
 */
export interface Offer {
  /** The offered version, `channels.stable.version`: always `x.y.z`. */
  latest: string
  publishedAt: string
  notesUrl: string
  security: boolean
  checkEveryHours: number
}

/** Interval used when the manifest gives none or an invalid one. @spec UPD-REQ-3 */
export const DEFAULT_CHECK_EVERY_HOURS = 72

const RELEASE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/
const ANY_VERSION = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})(-[0-9A-Za-z.-]{1,40})?$/

/** A JSON object, or null for anything else (array, null, string…). */
function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Reads a fetched manifest. Only `schemaVersion`, `checkEveryHours` and `channels.stable` count:
 * other channels (beta) and unknown fields are ignored, so the manifest can grow without
 * breaking installs. Returns null, offering nothing, when the schema is not 1, there is no stable
 * channel or its version is not `x.y.z`. `checkEveryHours` is kept as given;
 * {@link checkIntervalHours} decides what to do with a bad one.
 * @spec UPD-REQ-36
 */
export function parseManifest(data: unknown): Offer | null {
  const d = object(data)
  if (!d || d.schemaVersion !== 1) return null
  const stable = object(object(d.channels)?.stable)
  if (!stable || typeof stable.version !== "string" || !RELEASE.test(stable.version)) return null
  return {
    latest: stable.version,
    publishedAt: typeof stable.publishedAt === "string" ? stable.publishedAt : "",
    notesUrl:
      typeof stable.notesUrl === "string" && /^https:\/\//.test(stable.notesUrl)
        ? stable.notesUrl
        : "",
    security: stable.security === true,
    checkEveryHours: d.checkEveryHours as number,
  }
}

/**
 * Hours between two reads: the manifest's `checkEveryHours` when it is an integer in 1–720,
 * otherwise 72.
 * @spec UPD-REQ-3
 */
export function checkIntervalHours(
  file: Pick<Offer, "checkEveryHours"> | null | undefined,
): number {
  const h = file?.checkEveryHours
  return Number.isInteger(h) && (h as number) >= 1 && (h as number) <= 720
    ? (h as number)
    : DEFAULT_CHECK_EVERY_HOURS
}

/**
 * Compares two versions by major.minor.patch as numbers; a pre-release `x.y.z-…` sorts before
 * `x.y.z`. Returns null when either cannot be read.
 * @spec UPD-REQ-9
 */
export function compareVersions(a: string, b: string): number | null {
  const pa = ANY_VERSION.exec(a.trim())
  const pb = ANY_VERSION.exec(b.trim())
  if (!pa || !pb) return null
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i])
    if (d !== 0) return Math.sign(d)
  }
  const preA = pa[4] ? 1 : 0
  const preB = pb[4] ? 1 : 0
  // Same x.y.z: the release is newer than any of its pre-releases.
  return Math.sign(preB - preA)
}

/**
 * Whether `latest` is available to an install running `running`. Nothing is available when the
 * running version is unknown.
 * @spec UPD-REQ-9
 */
export function isAvailable(running: string | null, latest: string | null | undefined): boolean {
  if (!running || !latest) return false
  const cmp = compareVersions(latest, running)
  return cmp !== null && cmp > 0
}

type Env = Record<string, string | undefined>

const ON = new Set(["true", "1", "yes", "on"])
const OFF = new Set(["false", "0", "no", "off"])

function flag(raw: string | undefined): boolean | undefined {
  const v = (raw ?? "").trim().toLowerCase()
  if (ON.has(v)) return true
  if (OFF.has(v)) return false
  return undefined
}

/** Whether the manifest may be read at all. @spec UPD-REQ-6 */
export function updateCheckEnabled(env: Env): boolean {
  return flag(env.TEROS_UPDATE_CHECK) !== false
}

export type AutoUpdateSource = "TEROS_AUTOUPDATE" | "setup" | "default"

export interface AutoUpdateState {
  enabled: boolean
  source: AutoUpdateSource
  /** A variable decides: the Setup switch is shown read-only. */
  locked: boolean
}

/**
 * Automatic updates: `TEROS_AUTOUPDATE` wins, then the switch saved in Setup, then on.
 * @spec UPD-REQ-14
 */
export function resolveAutoUpdate(env: Env, saved: boolean | null | undefined): AutoUpdateState {
  const variable = flag(env.TEROS_AUTOUPDATE)
  if (variable !== undefined) return { enabled: variable, source: "TEROS_AUTOUPDATE", locked: true }
  if (typeof saved === "boolean") return { enabled: saved, source: "setup", locked: false }
  return { enabled: true, source: "default", locked: false }
}

/** True for a version the updater may be asked to install: x.y.z only. @spec UPD-NFR-2 */
export function isTargetVersion(v: unknown): v is string {
  return typeof v === "string" && RELEASE.test(v)
}
