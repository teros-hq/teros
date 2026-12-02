/**
 * Restart of this backend process, shared by `POST /admin/restart` and the
 * Community Admin App's reload.
 *
 * The backend sends itself SIGTERM after a delay. Whatever supervises it starts
 * it again: pm2 on our own servers, Docker's `restart: unless-stopped` on a
 * compose install (checked 2026-11-30: the process exits with code 0 and the
 * container comes back on the code it is configured to run).
 *
 * Why the delay: the permission flow ends the agent's turn BEFORE the restart
 * tool runs. With a 100ms delay the backend died before the tool result reached
 * the conversation and started the continuation turn, leaving the channel with
 * running=false, so the resume-service did not rescue the conversation.
 * With 10s: result delivered -> turn starts -> setRunning(true) -> backend
 * dies -> boot scan finds running=true -> system_resume wakes the agent.
 * See incident 2026-11-02 (3 occurrences).
 *
 * Margin: 10s < watchdog shutdown 25s < pm2 kill_timeout 30s — no overlap.
 */
export const RESTART_DELAY_MS = 10_000

/**
 * Schedules SIGTERM to this process after `RESTART_DELAY_MS` and returns at once.
 * @spec CADM-REQ-2
 */
export function scheduleSelfRestart(
  options: {
    delayMs?: number
    kill?: () => void
    schedule?: (fn: () => void, ms: number) => unknown
  } = {},
): { delayMs: number } {
  const delayMs = options.delayMs ?? RESTART_DELAY_MS
  const kill = options.kill ?? (() => process.kill(process.pid, "SIGTERM"))
  const schedule = options.schedule ?? setTimeout
  schedule(() => {
    console.log("🔄 Initiating graceful restart...")
    kill()
  }, delayMs)
  return { delayMs }
}
