import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverUntilAnswered, type DiscoveryAttempt } from '../../src/bootstrap/station-discovery';

function backoff() {
  const slept: number[] = [];
  return { slept, firstDelayMs: 60_000, maxDelayMs: 15 * 60_000, sleep: async (ms: number) => void slept.push(ms) };
}

const COMPANY_OS_DOWN = { stationId: 'teros', appId: 'app.company-os', error: 'session_open failed: timeout' };

let warnings: string[] = [];
const realWarn = console.warn;
beforeEach(() => {
  warnings = [];
  console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
});
afterEach(() => {
  console.warn = realWarn;
});

describe('the backend discovers the Station apps even when some do not answer', () => {
  it('a Station that answers at once is asked once and the Policies are left to the boot sync', async () => {
    const b = backoff();
    let synced = 0;
    const attempts = await discoverUntilAnswered(async () => ({ found: 3, errors: [] }), async () => void synced++, b);
    expect(attempts).toBe(1);
    expect(b.slept).toEqual([]);
    expect(synced).toBe(0);
  });

  it('[AASTN-AC-49] Company OS failing while Hello works: Hello is synced at once, Company OS is asked again with a wait that doubles to the cap', async () => {
    const b = backoff();
    const answers: DiscoveryAttempt[] = [
      ...Array.from({ length: 6 }, () => ({ found: 1, errors: [COMPANY_OS_DOWN] })),
      { found: 2, errors: [] },
    ];
    let synced = 0;
    const attempts = await discoverUntilAnswered(async () => answers.shift() as DiscoveryAttempt, async () => void synced++, b);
    expect(attempts).toBe(7);
    expect(b.slept).toEqual([60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
    expect(synced).toBe(7);
    expect(warnings.filter((w) => w.includes('app.company-os on teros did not answer'))).toHaveLength(6);
  });

  it('logs the failing app once per attempt, without the token', async () => {
    const b = backoff();
    const answers: DiscoveryAttempt[] = [{ found: 1, errors: [COMPANY_OS_DOWN] }, { found: 2, errors: [] }];
    await discoverUntilAnswered(async () => answers.shift() as DiscoveryAttempt, () => undefined, b);
    expect(warnings.filter((w) => w.includes('did not answer'))).toEqual([
      '[AgentApps] app.company-os on teros did not answer the catalog discovery: session_open failed: timeout',
    ]);
  });

  it('a Station that is not up yet finds nothing, so nothing is synced until it answers', async () => {
    const b = backoff();
    const answers: DiscoveryAttempt[] = [
      { found: 0, errors: [{ stationId: 'teros', error: 'fetch failed' }] },
      { found: 4, errors: [] },
    ];
    let synced = 0;
    const attempts = await discoverUntilAnswered(async () => answers.shift() as DiscoveryAttempt, async () => void synced++, b);
    expect(attempts).toBe(2);
    expect(synced).toBe(1);
    expect(warnings).toContain('[AgentApps] Station teros did not answer the catalog discovery: fetch failed');
  });

  it('a discovery that throws counts as no answer', async () => {
    const b = backoff();
    let calls = 0;
    const attempts = await discoverUntilAnswered(async () => {
      calls++;
      if (calls === 1) throw new Error('fetch failed');
      return { found: 1, errors: [] };
    }, () => undefined, b);
    expect(attempts).toBe(2);
    expect(b.slept).toEqual([60_000]);
  });

  it('server-bootstrap runs the boot discovery through it with the per-app errors', () => {
    const source = readFileSync(join(import.meta.dir, '../../src/bootstrap/server-bootstrap.ts'), 'utf8');
    expect(source).toContain('void discoverUntilAnswered(discover, () => currentStationAccess()?.syncAllPolicies())');
    expect(source).toContain('return { found: result.discovered.length, errors: result.errors }');
  });
});
