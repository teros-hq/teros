/**
 * Community updates: reads the get.teros.ai manifest on a schedule, tells system admins what is
 * available, starts updates (on request, or automatically in the install window) and reports
 * how the last one ended. A failure to read it never reaches a person or the start.
 *
 * @spec UPD-REQ-5 UPD-REQ-6 UPD-REQ-7 UPD-REQ-8 UPD-REQ-9 UPD-REQ-11 UPD-REQ-12 UPD-REQ-14
 * @spec UPD-REQ-16 UPD-REQ-17 UPD-REQ-18 UPD-REQ-19 UPD-REQ-31 UPD-REQ-37 UPD-REQ-38 UPD-NFR-1
 */

import type { UpdateRunner, UpdateStatusFile } from "./update-runner"
import type { InstallUpdatesDocument, UpdateStorePort } from "./update-store"
import {
  type AutoUpdateState,
  checkIntervalHours,
  isAvailable,
  type Offer,
  parseManifest,
  resolveAutoUpdate,
  updateCheckEnabled,
} from "./versions"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Where the manifest is read; `TEROS_UPDATE_URL` replaces it (UPD-REQ-29, UPD-REQ-35). */
export const DEFAULT_MANIFEST_URL = "https://get.teros.ai/manifest.json"
/** First read: between 1 and 10 minutes after start (UPD-REQ-5). */
export const FIRST_CHECK_DELAY_MS = MINUTE
export const FIRST_CHECK_SPREAD_MS = 9 * MINUTE
/** Each later read is shifted by up to 30 minutes (UPD-REQ-5). */
export const CHECK_SPREAD_MS = 30 * MINUTE
export const FETCH_TIMEOUT_MS = 10_000
/** Updates install at night: the window opens at 03:00, backend time zone (UPD-REQ-37). */
export const NIGHT_START_HOUR = 3
/** The night window lasts two hours, 03:00 to 05:00 (UPD-REQ-37). */
export const INSTALL_WINDOW_MS = 2 * HOUR
/** While a turn runs inside the window, try again this often. */
export const WINDOW_RETRY_MS = 5 * MINUTE
/** A closed notice of a security release comes back after this (UPD-REQ-12). */
export const SECURITY_RESHOW_MS = 24 * HOUR

export interface UpdateTimer {
  cancel(): void
}

export interface UpdateServiceDeps {
  store: UpdateStorePort
  runner: Pick<UpdateRunner, "available" | "running" | "readStatus" | "start" | "localWork">
  /** The running version (root package.json); null when it cannot be read. */
  runningVersion: string | null
  /** Whether an agent turn is running anywhere on the install. */
  turnsRunning: () => Promise<boolean>
  /** The manifest address; absent = get.teros.ai (UPD-REQ-29). */
  manifestUrl?: string
  /** Installer URL handed to the updater container; absent = get.teros.ai. */
  installUrl?: string
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  now?: () => Date
  random?: () => number
  schedule?: (run: () => void, delayMs: number) => UpdateTimer
  log?: (line: string) => void
  debug?: (line: string) => void
}

/** The available version, as the notice and the Updates row show it. */
export interface AvailableVersion {
  version: string
  security: boolean
  notesUrl: string
  publishedAt: string
}

/** Everything the Updates row and the notice show to one system admin. @spec UPD-REQ-31 */
export interface UpdatesStatus {
  checkEnabled: boolean
  runningVersion: string | null
  available: AvailableVersion | null
  lastCheckAt: string | null
  lastFailure: { at: string; error: string } | null
  auto: AutoUpdateState
  /**
   * Why the available version installs tonight between 03:00 and 05:00: automatic updates, an
   * admin's schedule, or null when it does not (UPD-REQ-37, UPD-REQ-38).
   */
  installsTonight: "automatic" | "scheduled" | null
  /** "Schedule for later" is offered (UPD-REQ-38). */
  canSchedule: boolean
  /** The install can be updated from inside Teros (its folder and updater are known). */
  canUpdate: boolean
  /** An update is running now, with its step. */
  inProgress: { step: string; version: string } | null
  /** How the last update ended, from the status file. */
  lastUpdate: {
    step: string
    version: string
    from: string
    at: string
    message: string
    log: string
  } | null
  /** Show this admin the notice of `available` (UPD-REQ-11, UPD-REQ-12). */
  showNotice: boolean
  /** Show this admin the result of the last update ("Updated to vX" or the failure). */
  showResult: boolean
  /** Developer Mode local work stopped the last automatic update (UPD-REQ-16). */
  blockedByLocalWork: string | null
  /** A version whose automatic update failed and is not tried again automatically. */
  failedAutoVersion: string | null
}

export class UpdateError extends Error {
  constructor(
    readonly code:
      | "CHECK_DISABLED"
      | "NO_UPDATE"
      | "UPDATE_RUNNING"
      | "NOT_EDITABLE"
      | "INVALID_INPUT"
      | "UNAVAILABLE",
    message: string,
  ) {
    super(message)
  }
}

function defaultSchedule(run: () => void, delayMs: number): UpdateTimer {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

const TERMINAL = new Set(["done", "failed"])

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class UpdateService {
  private checkTimer: UpdateTimer | null = null
  private autoTimer: UpdateTimer | null = null
  private stopped = false
  private blockedByLocalWork: string | null = null

  constructor(private readonly deps: UpdateServiceDeps) {}

  private env() {
    return this.deps.env ?? process.env
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  private spread(ms: number): number {
    return Math.floor((this.deps.random ?? Math.random)() * ms)
  }

  private debug(line: string): void {
    this.deps.debug?.(line)
  }

  private scheduleOn(slot: "check" | "auto", run: () => void, delayMs: number): void {
    if (this.stopped) return
    const timer = (this.deps.schedule ?? defaultSchedule)(run, Math.max(0, delayMs))
    if (slot === "check") {
      this.checkTimer?.cancel()
      this.checkTimer = timer
    } else {
      this.autoTimer?.cancel()
      this.autoTimer = timer
    }
  }

  checkEnabled(): boolean {
    return updateCheckEnabled(this.env())
  }

  /**
   * Reconciles how the last update ended, then plans the first read and the automatic update.
   * Never throws and never waits on the network.
   */
  async start(): Promise<void> {
    try {
      await this.reconcileLastUpdate()
      if (!this.checkEnabled()) {
        ;(this.deps.log ?? console.log)(
          "[updates] check off (TEROS_UPDATE_CHECK): this install never reads the manifest",
        )
        return
      }
      const doc = await this.deps.store.get()
      const now = this.now().getTime()
      const interval = checkIntervalHours(doc.lastRead?.file) * HOUR
      const due = !doc.lastRead || now - doc.lastRead.at.getTime() >= interval
      const delay = due
        ? FIRST_CHECK_DELAY_MS + this.spread(FIRST_CHECK_SPREAD_MS)
        : (doc.lastRead?.at.getTime() ?? now) + interval - now + this.spread(CHECK_SPREAD_MS)
      this.scheduleOn("check", () => void this.tick(), delay)
      await this.planAuto()
    } catch (err: unknown) {
      this.debug(`[updates] start: ${errorText(err)}`)
    }
  }

  stop(): void {
    this.stopped = true
    this.checkTimer?.cancel()
    this.autoTimer?.cancel()
  }

  /** A scheduled read. Always plans the next one. */
  async tick(): Promise<void> {
    let file: Offer | null = null
    try {
      if (this.checkEnabled()) file = await this.read()
    } catch (err: unknown) {
      this.debug(`[updates] tick: ${errorText(err)}`)
    }
    let next = checkIntervalHours(file) * HOUR
    if (!file) {
      const doc = await this.deps.store.get().catch(() => null)
      next = checkIntervalHours(doc?.lastRead?.file) * HOUR
    }
    this.scheduleOn("check", () => void this.tick(), next + this.spread(CHECK_SPREAD_MS))
    await this.planAuto().catch(() => {})
  }

  /**
   * Reads the manifest once. Records the result; returns what it offers, or null on failure.
   * @spec UPD-REQ-7 UPD-REQ-8 UPD-REQ-36
   */
  private async read(): Promise<Offer | null> {
    const at = this.now()
    let error: string
    try {
      const res = await (this.deps.fetchImpl ?? fetch)(
        this.deps.manifestUrl ?? DEFAULT_MANIFEST_URL,
        {
          method: "GET",
          headers: { "User-Agent": `Teros/${this.deps.runningVersion ?? "unknown"}` },
          credentials: "omit",
          redirect: "follow",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
      )
      if (res.ok) {
        const file = parseManifest(await res.json())
        if (file) {
          await this.deps.store.recordRead(at, file)
          return file
        }
        error = "the manifest does not match its schema"
      } else {
        error = `HTTP ${res.status}`
      }
    } catch (err: unknown) {
      error =
        (err as { name?: string } | null)?.name === "TimeoutError"
          ? `no answer within ${FETCH_TIMEOUT_MS / 1000} s`
          : errorText(err)
    }
    this.debug(`[updates] read failed: ${error}`)
    await this.deps.store.recordFailure(at, error).catch(() => {})
    return null
  }

  /** "Check now": reads at once, whatever the interval. @spec UPD-REQ-5 */
  async checkNow(): Promise<void> {
    if (!this.checkEnabled())
      throw new UpdateError("CHECK_DISABLED", "The update check is off (TEROS_UPDATE_CHECK).")
    const file = await this.read()
    if (file)
      this.scheduleOn(
        "check",
        () => void this.tick(),
        checkIntervalHours(file) * HOUR + this.spread(CHECK_SPREAD_MS),
      )
    await this.planAuto()
  }

  private available(doc: InstallUpdatesDocument): Offer | null {
    if (!this.checkEnabled()) return null
    const file = doc.lastRead?.file
    return file && isAvailable(this.deps.runningVersion, file.latest) ? file : null
  }

  // ── automatic updates ─────────────────────────────────────────────────────

  /** Next start of the night window at or after `from`, or its start when inside one. */
  private windowStart(from: Date): { start: number; inside: boolean } {
    const today = new Date(from)
    today.setHours(NIGHT_START_HOUR, 0, 0, 0)
    const t = from.getTime()
    if (t >= today.getTime() && t < today.getTime() + INSTALL_WINDOW_MS)
      return { start: today.getTime(), inside: true }
    if (t < today.getTime()) return { start: today.getTime(), inside: false }
    const tomorrow = new Date(today)
    tomorrow.setDate(tomorrow.getDate() + 1)
    return { start: tomorrow.getTime(), inside: false }
  }

  /**
   * Whether the available version installs tonight, and why: automatic updates on and that
   * version not failed automatically, or an admin scheduled that very version.
   * @spec UPD-REQ-37 UPD-REQ-38
   */
  private tonight(doc: InstallUpdatesDocument): "automatic" | "scheduled" | null {
    const file = this.available(doc)
    if (!file || !this.deps.runner.available()) return null
    if (doc.scheduledVersion === file.latest) return "scheduled"
    const auto = resolveAutoUpdate(this.env(), doc.autoUpdate)
    if (auto.enabled && doc.failedAutoVersion !== file.latest) return "automatic"
    return null
  }

  /** Plans the next night attempt, or none when nothing is due. @spec UPD-REQ-37 UPD-REQ-38 */
  async planAuto(): Promise<void> {
    this.autoTimer?.cancel()
    this.autoTimer = null
    const doc = await this.deps.store.get()
    if (!this.tonight(doc)) return
    const now = this.now()
    const { start, inside } = this.windowStart(now)
    this.scheduleOn("auto", () => void this.autoAttempt(), inside ? 0 : start - now.getTime())
  }

  /** One night attempt inside the window, automatic or scheduled. */
  async autoAttempt(): Promise<void> {
    try {
      const doc = await this.deps.store.get()
      const why = this.tonight(doc)
      const file = this.available(doc)
      if (!why || !file) return
      const now = this.now()
      const { inside } = this.windowStart(now)
      if (!inside) return void (await this.planAuto())
      if ((await this.deps.runner.running()) || (await this.deps.turnsRunning())) {
        this.scheduleOn("auto", () => void this.autoAttempt(), WINDOW_RETRY_MS)
        return
      }
      const work = await this.deps.runner.localWork()
      if (work.blocked) {
        this.blockedByLocalWork = work.message
        ;(this.deps.log ?? console.log)(
          "[updates] automatic update not started: Developer Mode has local work",
        )
        // Try again in tomorrow's window: the person may have cleared it by then.
        const next = this.windowStart(new Date(now.getTime() + INSTALL_WINDOW_MS))
        this.scheduleOn("auto", () => void this.autoAttempt(), next.start - now.getTime())
        return
      }
      this.blockedByLocalWork = null
      // A schedule runs once: whatever the result, it is not tried again (UPD-REQ-38). It is
      // recorded as automatic so a failure is not retried automatically either.
      if (why === "scheduled") await this.deps.store.setScheduledVersion(null)
      await this.begin(file.latest, true)
    } catch (err: unknown) {
      this.debug(`[updates] automatic attempt: ${errorText(err)}`)
    }
  }

  // ── running an update ─────────────────────────────────────────────────────

  private async begin(target: string, automatic: boolean): Promise<void> {
    await this.deps.store.recordStarted({
      version: target,
      from: this.deps.runningVersion,
      automatic,
      at: this.now(),
    })
    await this.deps.runner.start(target, this.deps.installUrl)
    ;(this.deps.log ?? console.log)(
      `[updates] ${automatic ? "automatic" : "requested"} update to v${target} started`,
    )
  }

  /** The version "Update now" or "Schedule for later" would install, or why none. */
  private async updatable(): Promise<Offer> {
    if (!this.deps.runner.available()) {
      throw new UpdateError(
        "UNAVAILABLE",
        "This install cannot be updated from inside Teros. Run the installer again.",
      )
    }
    const doc = await this.deps.store.get()
    const file = this.available(doc)
    if (!file) throw new UpdateError("NO_UPDATE", "No newer version is available.")
    if (await this.deps.runner.running()) {
      const step = this.deps.runner.readStatus()?.step ?? "preparing"
      throw new UpdateError("UPDATE_RUNNING", `An update is already running (${step}).`)
    }
    return file
  }

  /** "Update now": the target is always the `latest` of the last read. @spec UPD-REQ-17 UPD-REQ-18 */
  async updateNow(): Promise<void> {
    const file = await this.updatable()
    await this.begin(file.latest, false)
  }

  /**
   * "Schedule for later": the `latest` of the last read installs between 03:00 and 05:00.
   * @spec UPD-REQ-38
   */
  async scheduleTonight(): Promise<void> {
    const file = await this.updatable()
    await this.deps.store.setScheduledVersion(file.latest)
    await this.planAuto()
  }

  /** "Cancel schedule": removes the schedule; nothing starts. @spec UPD-REQ-38 */
  async cancelSchedule(): Promise<void> {
    await this.deps.store.setScheduledVersion(null)
    await this.planAuto()
  }

  /**
   * At start: when the last update this install started was automatic and failed, that version
   * is not tried again automatically.
   * @spec UPD-REQ-37 UPD-REQ-38 UPD-REQ-19
   */
  private async reconcileLastUpdate(): Promise<void> {
    const doc = await this.deps.store.get()
    const status = this.deps.runner.readStatus()
    const started = doc.lastStarted
    if (!status || !started || status.step !== "failed" || !started.automatic) return
    if (status.version && status.version !== started.version) return
    if (doc.failedAutoVersion !== started.version)
      await this.deps.store.setFailedAutoVersion(started.version)
  }

  // ── what admins see and change ────────────────────────────────────────────

  private showNotice(doc: InstallUpdatesDocument, file: Offer | null, userId: string): boolean {
    if (!file) return false
    const closed = doc.dismissals?.[userId]
    if (!closed || closed.version !== file.latest) return true
    return (
      file.security && this.now().getTime() - new Date(closed.at).getTime() >= SECURITY_RESHOW_MS
    )
  }

  private showResult(
    doc: InstallUpdatesDocument,
    status: UpdateStatusFile | null,
    userId: string,
  ): boolean {
    if (!status || !TERMINAL.has(status.step) || !doc.lastStarted) return false
    const at = Date.parse(status.at)
    if (Number.isNaN(at) || at < new Date(doc.lastStarted.at).getTime() - MINUTE) return false
    const seen = doc.resultSeen?.[userId]
    return !seen || new Date(seen).getTime() < at
  }

  /** The Updates row and the notice, for one system admin. @spec UPD-REQ-11 UPD-REQ-31 */
  async status(userId: string): Promise<UpdatesStatus> {
    const doc = await this.deps.store.get()
    const file = this.available(doc)
    const status = this.deps.runner.readStatus()
    const running = await this.deps.runner.running().catch(() => false)
    return {
      checkEnabled: this.checkEnabled(),
      runningVersion: this.deps.runningVersion,
      available: file
        ? {
            version: file.latest,
            security: file.security,
            notesUrl: file.notesUrl,
            publishedAt: file.publishedAt,
          }
        : null,
      lastCheckAt: doc.lastRead ? new Date(doc.lastRead.at).toISOString() : null,
      lastFailure: doc.lastFailure
        ? { at: new Date(doc.lastFailure.at).toISOString(), error: doc.lastFailure.error }
        : null,
      auto: resolveAutoUpdate(this.env(), doc.autoUpdate),
      installsTonight: running ? null : this.tonight(doc),
      canSchedule: !running && !!file && this.deps.runner.available() && !this.tonight(doc),
      canUpdate: this.deps.runner.available(),
      inProgress: running
        ? {
            step: status?.step ?? "preparing",
            version: status?.version ?? doc.lastStarted?.version ?? "",
          }
        : null,
      lastUpdate: status && TERMINAL.has(status.step) ? { ...status } : null,
      showNotice: !running && this.showNotice(doc, file, userId),
      showResult: !running && this.showResult(doc, status, userId),
      blockedByLocalWork: this.blockedByLocalWork,
      failedAutoVersion: doc.failedAutoVersion ?? null,
    }
  }

  /** Closes the notice of `version` for this admin. @spec UPD-REQ-12 */
  async dismiss(userId: string, version: string): Promise<void> {
    if (typeof version !== "string" || !version)
      throw new UpdateError("INVALID_INPUT", "version is required")
    await this.deps.store.dismiss(userId, { version, at: this.now() })
  }

  /** The admin saw the result of the last update. */
  async ackResult(userId: string): Promise<void> {
    await this.deps.store.markResultSeen(userId, this.now())
  }

  /** Saves the automatic updates switch. @spec UPD-REQ-14 */
  async setAuto(enabled: unknown): Promise<void> {
    if (typeof enabled !== "boolean")
      throw new UpdateError("INVALID_INPUT", "enabled must be true or false")
    const doc = await this.deps.store.get()
    if (resolveAutoUpdate(this.env(), doc.autoUpdate).locked) {
      throw new UpdateError(
        "NOT_EDITABLE",
        "Automatic updates are set by the variable TEROS_AUTOUPDATE; change it there.",
      )
    }
    await this.deps.store.setAuto(enabled)
    await this.planAuto()
  }
}
