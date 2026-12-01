import type { Transport } from "../../transport/types"
import type { IStorageDriver } from "../IStorageDriver"

/**
 * Longest time between the first unsaved change and its `desktop-state.save`.
 * @spec LAYOUT-REQ-1
 */
export const SAVE_WAIT_MS = 1000

export class PersistedDriver implements IStorageDriver {
  // Local cache: workspaceId → { key → value }
  private cache = new Map<string, Record<string, string>>()
  private dirty = new Set<string>()
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private getTransport: () => Transport,
    private getWorkspaceId: () => string | null,
  ) {}

  // Call when the active workspace changes, to pre-fill the cache
  async load(workspaceId: string): Promise<void> {
    try {
      const res = await this.getTransport().request<{ state: Record<string, string> | null }>(
        "desktop-state.get",
        { workspaceId },
      )
      if (res.state) {
        this.cache.set(workspaceId, res.state)
      }
    } catch {
      // If loading fails the cache stays empty — the stores start with their default state
    }
  }

  async getItem(key: string): Promise<string | null> {
    const wsId = this.getWorkspaceId()
    if (!wsId) return null
    return this.cache.get(wsId)?.[key] ?? null
  }

  async setItem(key: string, value: string): Promise<void> {
    const wsId = this.getWorkspaceId()
    if (!wsId) return
    const bucket = this.cache.get(wsId) ?? {}
    bucket[key] = value
    this.cache.set(wsId, bucket)
    this.dirty.add(wsId)
    this.scheduleSave()
  }

  async removeItem(key: string): Promise<void> {
    const wsId = this.getWorkspaceId()
    if (!wsId) return
    const bucket = this.cache.get(wsId)
    if (bucket) {
      delete bucket[key]
      this.dirty.add(wsId)
      this.scheduleSave()
    }
  }

  /**
   * Send every pending save now. Does nothing when nothing is pending.
   * @spec LAYOUT-REQ-2
   */
  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    for (const wsId of [...this.dirty]) this.save(wsId)
  }

  /**
   * Flush the pending save when the page is hidden, reloaded or closed.
   * Returns a function that removes the listeners.
   * @spec LAYOUT-REQ-2
   */
  flushOnLeave(win: Window, doc: Document): () => void {
    const onPageHide = () => this.flush()
    const onVisibilityChange = () => {
      if (doc.visibilityState === "hidden") this.flush()
    }
    win.addEventListener("pagehide", onPageHide)
    doc.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      win.removeEventListener("pagehide", onPageHide)
      doc.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }

  // One wait per batch of changes: the first change starts it, later changes
  // only update the cache it will send (LAYOUT-REQ-1).
  private scheduleSave(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => this.flush(), SAVE_WAIT_MS)
  }

  private async save(wsId: string): Promise<void> {
    const bucket = this.cache.get(wsId)
    this.dirty.delete(wsId)
    if (!bucket) return
    try {
      await this.getTransport().request("desktop-state.save", {
        workspaceId: wsId,
        state: bucket,
      })
    } catch {
      // Retried on the next setItem
      this.dirty.add(wsId)
    }
  }
}
