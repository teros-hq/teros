/**
 * Community telemetry: sends one report a day while it is on, and tells an
 * admin what it sends. A failure here never reaches a person or the start.
 *
 * @spec TELEM-REQ-3 TELEM-REQ-4 TELEM-REQ-5 TELEM-REQ-6 TELEM-REQ-12
 */

import type { TelemetryReport } from './telemetry-report';
import { resolveTelemetryState, type TelemetrySource, telemetryStartLine } from './telemetry-state';
import type { InstallTelemetryDocument, TelemetryStore } from './telemetry-store';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const FIRST_REPORT_DELAY_MS = 15 * MINUTE;
export const FIRST_REPORT_SPREAD_MS = 15 * MINUTE;
export const REPORT_EVERY_MS = 24 * HOUR;
export const REPORT_SPREAD_MS = 30 * MINUTE;
/** A start never sends when the previous attempt is younger than this. */
export const MIN_GAP_MS = 20 * HOUR;
export const SEND_TIMEOUT_MS = 5000;

export interface TelemetryTimer {
  cancel(): void;
}

export interface TelemetryServiceDeps {
  store: Pick<TelemetryStore, 'ensure' | 'get' | 'recordStart' | 'setEnabled' | 'claim' | 'recordResult'>;
  buildReport: (doc: InstallTelemetryDocument, now: Date) => Promise<TelemetryReport>;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  random?: () => number;
  schedule?: (run: () => void, delayMs: number) => TelemetryTimer;
  log?: (line: string) => void;
  debug?: (line: string) => void;
}

export interface TelemetryStatus {
  enabled: boolean;
  source: TelemetrySource;
  /** A variable decides: the switch is shown read-only. */
  locked: boolean;
  lastSentAt: string | null;
  lastAccepted: boolean | null;
  /** The report that would be sent now. */
  report: TelemetryReport | null;
}

export class TelemetryLockedError extends Error {
  constructor(readonly source: TelemetrySource) {
    super(`Telemetry is set by the variable ${source}; change it there.`);
  }
}

function defaultSchedule(run: () => void, delayMs: number): TelemetryTimer {
  const timer = setTimeout(run, delayMs);
  timer.unref?.();
  return { cancel: () => clearTimeout(timer) };
}

export class CommunityTelemetryService {
  private timer: TelemetryTimer | null = null;
  private stopped = false;

  constructor(private readonly deps: TelemetryServiceDeps) {}

  private env() {
    return this.deps.env ?? process.env;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private spread(ms: number): number {
    return Math.floor((this.deps.random ?? Math.random)() * ms);
  }

  private debug(line: string): void {
    this.deps.debug?.(line);
  }

  private plan(delayMs: number): void {
    if (this.stopped) return;
    this.timer?.cancel();
    this.timer = (this.deps.schedule ?? defaultSchedule)(() => void this.tick(), Math.max(MINUTE, delayMs));
  }

  /** Creates the install id, logs the state once and plans the first report. Never throws. */
  async start(): Promise<void> {
    try {
      const now = this.now();
      const doc = await this.deps.store.ensure(now);
      await this.deps.store.recordStart(now);
      (this.deps.log ?? console.log)(telemetryStartLine(resolveTelemetryState(this.env(), doc.enabled)));
    } catch (err: any) {
      this.debug(`[telemetry] start: ${err?.message ?? err}`);
    }
    this.plan(FIRST_REPORT_DELAY_MS + this.spread(FIRST_REPORT_SPREAD_MS));
  }

  stop(): void {
    this.stopped = true;
    this.timer?.cancel();
    this.timer = null;
  }

  /** One scheduled attempt. Always plans the next one. */
  async tick(): Promise<void> {
    let next = REPORT_EVERY_MS + this.spread(REPORT_SPREAD_MS);
    try {
      const now = this.now();
      const doc = await this.deps.store.ensure(now);
      const state = resolveTelemetryState(this.env(), doc.enabled);
      if (state.enabled) {
        if (await this.deps.store.claim(now, MIN_GAP_MS)) {
          await this.send(doc, state.url, now);
        } else if (doc.lastAttemptAt) {
          // Another process, or this install before a restart, sent recently.
          next = doc.lastAttemptAt.getTime() + REPORT_EVERY_MS - now.getTime() + this.spread(REPORT_SPREAD_MS);
        }
      }
    } catch (err: any) {
      this.debug(`[telemetry] tick: ${err?.message ?? err}`);
    }
    this.plan(next);
  }

  private async send(doc: InstallTelemetryDocument, url: string, now: Date): Promise<void> {
    let status: number | undefined;
    try {
      const report = await this.deps.buildReport(doc, now);
      const res = await (this.deps.fetchImpl ?? fetch)(`${url}/v1/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(report),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      status = res.status;
    } catch (err: any) {
      this.debug(`[telemetry] send: ${err?.message ?? err}`);
    }
    const ok = status !== undefined && status >= 200 && status < 300;
    await this.deps.store.recordResult({ at: now, ok, ...(status !== undefined ? { status } : {}) });
  }

  async status(): Promise<TelemetryStatus> {
    const now = this.now();
    const doc = await this.deps.store.ensure(now);
    const state = resolveTelemetryState(this.env(), doc.enabled);
    const report = await this.deps.buildReport(doc, now).catch(() => null);
    return {
      enabled: state.enabled,
      source: state.source,
      locked: state.locked,
      lastSentAt: doc.lastResult ? doc.lastResult.at.toISOString() : null,
      lastAccepted: doc.lastResult ? doc.lastResult.ok : null,
      report,
    };
  }

  /** Saves the Setup switch. Off takes effect at once: the next tick sends nothing. */
  async setEnabled(enabled: boolean): Promise<TelemetryStatus> {
    const doc = await this.deps.store.ensure(this.now());
    const state = resolveTelemetryState(this.env(), doc.enabled);
    if (state.locked) throw new TelemetryLockedError(state.source);
    await this.deps.store.setEnabled(enabled);
    return this.status();
  }
}
