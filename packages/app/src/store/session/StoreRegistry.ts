import type { Resettable } from './types'

export class StoreRegistryImpl {
  private stores = new Map<string, Resettable>()

  /**
   * Registers a store. It is called automatically when the store is created
   * (via createSessionStore) or manually for special stores.
   */
  register(name: string, store: Resettable): void {
    if (this.stores.has(name)) {
      console.warn(`[StoreRegistry] Store "${name}" already registered, replacing.`)
    }
    this.stores.set(name, store)
  }

  /**
   * Resets ALL registered stores.
   * Continues even if one fails — a partial reset is reported (lib/observability).
   */
  async resetAll(): Promise<void> {
    const errors: Array<{ name: string; error: unknown }> = []

    for (const [name, store] of this.stores) {
      try {
        await store.resetSession()
      } catch (error) {
        errors.push({ name, error })
        console.error(`[StoreRegistry] Failed to reset "${name}":`, error)
      }
    }

    if (errors.length > 0) {
      const err = new Error(
        `Session reset incomplete: ${errors.map((e) => e.name).join(', ')}`,
      )
      // Lazy import observability so tests (which run without React Native) don't crash
      try {
        const { reportError } = require('../../lib/observability')
        reportError(err, { extra: { failedStores: errors.map((e) => e.name) } })
      } catch {
        console.error('[StoreRegistry]', err)
      }
    }
  }

  /** For debugging and tests: lists all registered stores */
  getRegisteredStores(): string[] {
    return [...this.stores.keys()]
  }
}

export const storeRegistry = new StoreRegistryImpl()
