import { useEffect } from "react"
import { type SetupCapabilities, type SetupStatus, setupActionCount, summarizeSections } from "@teros/shared"
import { getTerosClient } from "../services/terosClientSingleton"
import { isAdminRole } from "../services/windowRegistry"
import { useAuthStore } from "./authStore"
import { createSessionStore } from "./session/createSessionStore"

interface SetupState {
  status: SetupStatus | null
  capabilities: SetupCapabilities | null
  loading: boolean
  setStatus: (status: SetupStatus) => void
  setCapabilities: (capabilities: SetupCapabilities | undefined) => void
  refresh: () => Promise<SetupStatus | null>
  resetSession: () => void
}

export const useSetupStore = createSessionStore<SetupState>("setup", (set) => ({
  status: null,
  capabilities: null,
  loading: false,
  setStatus: (status) => set({ status, capabilities: status.capabilities }),
  setCapabilities: (capabilities) => {
    if (capabilities) set({ capabilities })
  },
  refresh: async () => {
    if (useAuthStore.getState().user?.edition === "cloud") return null
    set({ loading: true })
    try {
      const status = await getTerosClient().setup.status()
      set({ status, capabilities: status.capabilities, loading: false })
      return status
    } catch (err) {
      console.warn("[setup] status failed:", err)
      set({ loading: false })
      return null
    }
  },
  resetSession: () => set({ status: null, capabilities: null, loading: false }),
}))

export type SetupCapability = keyof SetupCapabilities

export interface SetupGuidance {
  active: boolean
  isAdmin: boolean
  missing: (capability: SetupCapability) => boolean
}

export function useSetupGuidance(): SetupGuidance {
  const edition = useAuthStore((s) => s.user?.edition)
  const role = useAuthStore((s) => s.user?.role)
  const statusEdition = useSetupStore((s) => s.status?.edition)
  const capabilities = useSetupStore((s) => s.capabilities)
  const active = (statusEdition ?? edition) !== "cloud" && edition !== "cloud" && !!capabilities
  return {
    active,
    isAdmin: isAdminRole(role),
    missing: (capability) => active && capabilities?.[capability] === false,
  }
}

export function pendingSetupCount(status: SetupStatus | null): number {
  if (!status?.isAdmin || status.edition === "cloud") return 0
  return setupActionCount(summarizeSections(status.requirements))
}

let ensureRequested = false

export function useEnsureSetupStatus(): void {
  const user = useAuthStore((s) => s.user)
  const hasStatus = useSetupStore((s) => !!s.status)
  useEffect(() => {
    if (!user || hasStatus || ensureRequested) return
    if (user.edition === "cloud") return
    ensureRequested = true
    void useSetupStore
      .getState()
      .refresh()
      .finally(() => {
        ensureRequested = false
      })
  }, [user, hasStatus])
}
