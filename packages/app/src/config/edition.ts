/**
 * Deployment edition as the app knows it at runtime (ONB-REQ-1).
 *
 * The frontend image is published once for every deployment (WEBCFG), so the
 * edition cannot be a build-time constant: it comes from `profile.get` and is
 * kept on the auth store's user.
 *
 * @spec ONB-REQ-1
 */
import { useAuthStore } from "../store/authStore"
import { runtimeEdition } from "./runtime"
import { DEFAULT_TEROS_EDITION } from "@teros/shared"

export type Edition = "self-hosted" | "cloud"

export const DEFAULT_EDITION: Edition = DEFAULT_TEROS_EDITION

/** The edition recorded for the signed-in user, or the default. */
export function resolveEdition(value: string | undefined | null): Edition {
  return value === "cloud" || value === "self-hosted" ? value : DEFAULT_EDITION
}

/** React hook: the current deployment edition. */
export function useEdition(): Edition {
  return useAuthStore((s) => resolveEdition(s.user?.edition))
}

const REMEMBERED_EDITION_KEY = "teros.edition"

function webStorage(): Storage | undefined {
  try {
    return typeof globalThis !== "undefined" ? (globalThis as any).localStorage : undefined
  } catch {
    return undefined
  }
}

export function rememberedEdition(): Edition | undefined {
  try {
    const value = webStorage()?.getItem(REMEMBERED_EDITION_KEY)
    return value === "cloud" || value === "self-hosted" ? value : undefined
  } catch {
    return undefined
  }
}

export function rememberEdition(value: string | undefined | null): void {
  if (value !== "cloud" && value !== "self-hosted") return
  try {
    webStorage()?.setItem(REMEMBERED_EDITION_KEY, value)
  } catch {}
}

export function installEditionMemory(): () => void {
  rememberEdition(useAuthStore.getState().user?.edition)
  return useAuthStore.subscribe((state) => rememberEdition(state.user?.edition))
}

export function resolvePublicEdition(userEdition: string | undefined | null): Edition {
  if (userEdition === "cloud" || userEdition === "self-hosted") return userEdition
  const configured = runtimeEdition()
  if (configured) return configured
  return rememberedEdition() ?? DEFAULT_EDITION
}

export function usePublicEdition(): Edition {
  const userEdition = useAuthStore((s) => s.user?.edition)
  return resolvePublicEdition(userEdition)
}
