#!/usr/bin/env node
// Health polling for the deploy (TER-519).
//
// Replaces the fragile `sleep 15` + single-curl in deploy-server.sh with a real
// poll against the deep /health (TER-418): the deploy only continues when the
// backend answers 200 + {status:'ok'}; if it does not come up within the time
// budget, this process exits != 0 and deploy-server.sh triggers the rollback.
//
// The recurring false negative (incident 2026-05-28, PR #122) came from the
// backend in fork-mode taking a few extra seconds to load all the MCAs/
// connections after the restart; the fixed `sleep 15` measured it too early. A
// loop with retries removes it without masking a genuinely broken deploy: if the
// deep /health returns 503 (Mongo down) it retries until the timeout and aborts.
//
// No dependencies (Node 20+ global fetch). The pure logic is extracted so it can
// be BITTEN with bun:test (tests/unit/scripts/wait-for-health.test.ts).

import { fileURLToPath } from 'node:url'

/**
 * Decides whether a /health response means "backend ready".
 *
 * The deep /health (TER-418) answers 200 + {status:'ok'} ONLY when Mongo
 * is alive, and 503 + {status:'degraded'} if a critical dep is down. "Ready" requires
 * BOTH: the 200 code AND status === 'ok'. A 200 with an unexpected body (an
 * intermediate proxy, an error page that returns 200, etc.) does NOT count as ready.
 */
export function isHealthy(statusCode, body) {
  return statusCode === 200 && !!body && body.status === 'ok'
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Polls `url` until isHealthy() or the attempts run out.
 *
 * Returns { ok, attempts, lastError }: ok=true as soon as it is ready (cuts the
 * loop short), attempts = number of attempts consumed. fetchImpl/sleepImpl/logImpl are
 * injected to test without network or real waits.
 */
export async function pollHealth({
  url,
  attempts = 30,
  intervalMs = 2000,
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
  logImpl = () => {},
}) {
  let lastError = 'no attempt made'
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchImpl(url)
      let body = null
      try {
        body = await res.json()
      } catch {
        body = null
      }
      if (isHealthy(res.status, body)) {
        logImpl(`[health] ready on attempt ${attempt}/${attempts} (HTTP ${res.status})`)
        return { ok: true, attempts: attempt, lastError: '' }
      }
      lastError = `HTTP ${res.status}${body && body.status ? ` status=${body.status}` : ''}`
      logImpl(`[health] attempt ${attempt}/${attempts}: not ready — ${lastError}`)
    } catch (err) {
      lastError = err && err.message ? err.message : String(err)
      logImpl(`[health] attempt ${attempt}/${attempts}: unreachable — ${lastError}`)
    }
    // Do not sleep after the last attempt: the budget is already spent.
    if (attempt < attempts) await sleepImpl(intervalMs)
  }
  return { ok: false, attempts, lastError }
}

// --- CLI ---
// Only runs when invoked directly (node scripts/wait-for-health.mjs <url> …),
// never when the test imports it.
/**
 * Parses argv. The interval is expressed in SECONDS (the natural unit for an operator
 * reading deploy-server.sh), converted to ms internally. The arg used to be ms and
 * deploy-server.sh passed `2` meaning 2s → ~60ms polling and a false
 * rollback on every deploy (TER-519). Extracted from main() so it can be BITTEN with a test.
 */
export function parseCliArgs(argv) {
  const url = argv[2] ?? null
  const attempts = argv[3] ? Number(argv[3]) : 30
  const intervalSec = argv[4] ? Number(argv[4]) : 2
  return { url, attempts, intervalMs: intervalSec * 1000 }
}

async function main() {
  const { url, attempts, intervalMs } = parseCliArgs(process.argv)
  if (!url) {
    console.error('usage: node wait-for-health.mjs <url> [attempts] [intervalSec]')
    process.exit(2)
  }
  const result = await pollHealth({
    url,
    attempts,
    intervalMs,
    logImpl: (m) => console.log(m),
  })
  if (result.ok) {
    console.log(`[health] OK after ${result.attempts} attempt(s)`)
    process.exit(0)
  }
  console.error(`[health] FAILED after ${result.attempts} attempt(s) — last error: ${result.lastError}`)
  process.exit(1)
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (invokedDirectly) {
  main()
}
