export interface DiscoveryError {
  stationId: string;
  appId?: string;
  error: string;
}

export interface DiscoveryAttempt {
  found: number;
  errors: DiscoveryError[];
}

export interface DiscoveryBackoff {
  firstDelayMs: number;
  maxDelayMs: number;
  sleep: (ms: number) => Promise<void>;
}

const DEFAULT_BACKOFF: DiscoveryBackoff = {
  firstDelayMs: 5_000,
  maxDelayMs: 15 * 60_000,
  sleep: (ms) => new Promise((done) => setTimeout(done, ms).unref?.()),
};

function describe(error: DiscoveryError): string {
  return error.appId ? `${error.appId} on ${error.stationId}` : `Station ${error.stationId}`;
}

export async function discoverUntilAnswered(
  discover: () => Promise<DiscoveryAttempt>,
  syncPolicies: () => Promise<void> | undefined,
  backoff: DiscoveryBackoff = DEFAULT_BACKOFF,
): Promise<number> {
  let delay = backoff.firstDelayMs;
  for (let attempt = 1; ; attempt++) {
    let result: DiscoveryAttempt = { found: 0, errors: [{ stationId: 'all', error: 'discovery threw' }] };
    try {
      result = await discover();
    } catch (err) {
      console.error('[AgentApps] Catalog discovery failed:', err instanceof Error ? err.message : err);
    }
    if (result.found > 0 && (attempt > 1 || result.errors.length > 0)) {
      await syncPolicies()?.catch((err) =>
        console.warn('[station] Could not sync agent Policies:', err instanceof Error ? err.message : err),
      );
    }
    if (result.errors.length === 0) return attempt;
    for (const error of result.errors) {
      console.warn(`[AgentApps] ${describe(error)} did not answer the catalog discovery: ${error.error}`);
    }
    console.warn(`[AgentApps] Asking again in ${Math.round(delay / 1000)}s`);
    await backoff.sleep(delay);
    delay = Math.min(delay * 2, backoff.maxDelayMs);
  }
}
