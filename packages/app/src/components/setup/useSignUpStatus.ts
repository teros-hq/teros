import { useEffect, useState } from "react"
import { backendUrl } from "../../config/runtime"
import { usePublicEdition } from "../../config/edition"

export async function fetchEmailSignUpAvailable(
  backendBase: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!backendBase) return true
  try {
    const res = await fetchImpl(`${backendBase.replace(/\/$/, "")}/api/sign-up-status`, {
      method: "GET",
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return true
    const body = (await res.json()) as { emailCode?: unknown } | null
    return body?.emailCode !== false
  } catch {
    return true
  }
}

export function useEmailSignUpAvailable(): boolean {
  const [available, setAvailable] = useState(true)
  const cloud = usePublicEdition() === "cloud"
  useEffect(() => {
    if (cloud) return
    let alive = true
    fetchEmailSignUpAvailable(backendUrl()).then((value) => {
      if (alive) setAvailable(value)
    })
    return () => {
      alive = false
    }
  }, [cloud])
  return cloud || available
}
