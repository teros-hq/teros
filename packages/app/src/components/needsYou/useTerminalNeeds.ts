/**
 * The terminals waiting for the person, across their workspaces (kept by
 * TerminalNeedsWatcher). Read by the general notices next to
 * usePendingPermissions.
 */

import { useEffect, useMemo, useState } from "react"
import { useAuthStore } from "../../store/authStore"
import { useNavbarStore } from "../../store/navbarStore"
import { selectTerminalNeeds, type TerminalNeed, useTerminalNeedsStore } from "./terminalNeeds"

export function useTerminalNeeds(): TerminalNeed[] {
  const feeds = useTerminalNeedsStore((s) => s.feeds)
  const workspaces = useNavbarStore((s) => s.workspaces)
  const me = useAuthStore((s) => s.user?.userId)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(tick)
  }, [])
  return useMemo(() => selectTerminalNeeds(feeds, workspaces, me ?? "", now), [feeds, workspaces, me, now])
}
