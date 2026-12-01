import { create, type StateCreator, type StoreApi } from 'zustand'
import { storeRegistry } from './StoreRegistry'
import type { Resettable } from './types'

/**
 * Creates a Zustand store that self-registers in the StoreRegistry.
 * The state MUST include a `resetSession()` method.
 */
export function createSessionStore<T extends Resettable>(
  name: string,
  creator: StateCreator<T>,
) {
  const store = create<T>(creator)

  // Self-register in the registry
  storeRegistry.register(name, {
    resetSession: () => store.getState().resetSession(),
  })

  return store
}

export function registerSessionStore<T>(
  name: string,
  store: StoreApi<T> & { persist?: { clearStorage: () => void } },
) {
  storeRegistry.register(name, {
    resetSession: () => {
      store.setState(store.getInitialState(), true)
      store.persist?.clearStorage()
    },
  })
}
