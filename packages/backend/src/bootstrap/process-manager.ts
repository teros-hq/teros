/**
 * Process-manager readiness signal (TER-418).
 *
 * `ecosystem.prod.config.cjs` declares `wait_ready: true` + `listen_timeout: 10000`:
 * PM2 waits for a `ready` signal over the IPC channel before considering the process
 * started. Until now that signal was NEVER sent (0 calls to `process.send`
 * in the backend), so PM2 burned the whole `listen_timeout` (10 s) on EVERY
 * restart before marking the process online — 10 s of phantom "readiness" in
 * every deploy, and a readiness that does not reflect the real state of the server.
 *
 * `process.send` only exists when the process was forked with an IPC channel (PM2,
 * cluster mode). Standalone (`tsx src/index.ts` in local/test) it is undefined,
 * so the optional chaining avoids a crash when starting outside PM2.
 */

/**
 * Signals the process manager (PM2) that the backend is ready to receive
 * traffic. Call it ONCE, from the `httpServer.listen()` callback — when the
 * server already accepts connections. No-op when there is no IPC channel.
 */
export function notifyProcessManagerReady(proc: Pick<NodeJS.Process, 'send'> = process): void {
  proc.send?.('ready')
}
