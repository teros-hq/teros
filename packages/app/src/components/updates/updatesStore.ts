/**
 * The update state the notice and Setup > Updates share. Only system admins of a community
 * install ever load it: anyone else makes no request (UPD-REQ-10).
 *
 * While an update runs the backend goes down: `updating` keeps the "Updating Teros…" state on
 * screen through the failed requests, until the backend answers again and says how it ended.
 *
 * @spec UPD-REQ-10 UPD-REQ-11 UPD-REQ-12 UPD-REQ-19 UPD-REQ-31 UPD-REQ-38
 */

import { create } from "zustand"
import { getTerosClient } from "../../services/terosClientSingleton"
import type { UpdatesStatus } from "../../services/UpdatesApi"
import { isAdminRole } from "../../services/windowRegistry"

export interface UpdatesState {
  status: UpdatesStatus | null
  /** An update was started from this app, or the backend says one runs: show its progress. */
  updating: boolean
  /** The last action that failed, as the backend said it. */
  error: string | null
  busy: boolean
  refresh: () => Promise<UpdatesStatus | null>
  checkNow: () => Promise<void>
  updateNow: () => Promise<void>
  scheduleTonight: () => Promise<void>
  cancelSchedule: () => Promise<void>
  setAuto: (enabled: boolean) => Promise<void>
  dismiss: () => Promise<void>
  ackResult: () => Promise<void>
  reset: () => void
}

/** Whether this person may see updates at all: a system admin of a community install. */
export function mayUseUpdates(
  user: { role?: string | null; edition?: string | null } | null | undefined,
): boolean {
  return !!user && isAdminRole(user.role) && user.edition !== "cloud"
}

export type UpdatesBadge = {
  tone: "g" | "a" | "r" | "i" | "neutral"
  key: "upToDate" | "available" | "security" | "checkOff" | "updating" | "notChecked"
}

/** The badge of Setup > Updates and its Summary row. @spec UPD-REQ-31 */
export function updatesBadge(status: UpdatesStatus | null): UpdatesBadge | null {
  if (!status) return null
  if (status.inProgress) return { tone: "i", key: "updating" }
  if (!status.checkEnabled) return { tone: "a", key: "checkOff" }
  if (status.available)
    return status.available.security
      ? { tone: "r", key: "security" }
      : { tone: "i", key: "available" }
  // Nothing read yet: "up to date" would be a guess.
  if (!status.lastCheckAt) return { tone: "neutral", key: "notChecked" }
  return { tone: "g", key: "upToDate" }
}

/** After "Update now", progress stays on screen at most this long without a result. */
export const UPDATING_GRACE_MS = 10 * 60_000

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export const useUpdatesStore = create<UpdatesState>((set, get) => {
  /** When "Update now" was pressed here; null otherwise. */
  let startedAt: number | null = null

  /**
   * Whether to show progress for a status: the backend says an update runs, or one was started
   * here and has not ended yet. Between "Update now" and the updater appearing, or while the
   * backend restarts, a status can come back with no `inProgress`.
   */
  const updatingFor = (status: UpdatesStatus): boolean => {
    if (status.inProgress) return true
    if (startedAt === null) return false
    if (status.showResult || Date.now() - startedAt > UPDATING_GRACE_MS) {
      startedAt = null
      return false
    }
    return true
  }

  /** Runs an action that answers the new status. */
  const act = async (run: () => Promise<UpdatesStatus>) => {
    set({ busy: true, error: null })
    try {
      const status = await run()
      set({ status, busy: false, updating: updatingFor(status) })
    } catch (err) {
      set({ busy: false, error: message(err) })
      throw err
    }
  }

  return {
    status: null,
    updating: false,
    error: null,
    busy: false,
    refresh: async () => {
      try {
        const status = await getTerosClient().updates.status()
        set({ status, updating: updatingFor(status) })
        return status
      } catch {
        // While updating, the backend is down or restarting: keep showing progress.
        return null
      }
    },
    checkNow: () => act(() => getTerosClient().updates.checkNow()),
    updateNow: async () => {
      await act(() => getTerosClient().updates.updateNow())
      startedAt = Date.now()
      set({ updating: true })
    },
    scheduleTonight: () => act(() => getTerosClient().updates.scheduleTonight()),
    cancelSchedule: () => act(() => getTerosClient().updates.cancelSchedule()),
    setAuto: (enabled) => act(() => getTerosClient().updates.setAuto(enabled)),
    dismiss: async () => {
      const version = get().status?.available?.version
      if (version) await act(() => getTerosClient().updates.dismiss(version))
    },
    ackResult: () => act(() => getTerosClient().updates.ackResult()),
    reset: () => {
      startedAt = null
      set({ status: null, updating: false, error: null, busy: false })
    },
  }
})
