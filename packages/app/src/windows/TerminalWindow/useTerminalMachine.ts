import { useCallback, useEffect, useState } from "react"
import { getTerosClient } from "../../services/terosClientSingleton"

export interface TerminalMachine {
  appId: string
  mcaId: string
  status: string | null
}

interface MachineAnswer {
  workspaceId?: string
  machine?: TerminalMachine | null
}

export function useTerminalMachine(workspaceId?: string): {
  appId: string | null
  mcaId: string | null
  status: string | null
  loading: boolean
  reload: () => void
} {
  const [machine, setMachine] = useState<TerminalMachine | null>(null)
  const [loading, setLoading] = useState(true)
  const [nonce, setNonce] = useState(0)
  const client = getTerosClient()

  useEffect(() => {
    void nonce
    if (!workspaceId || !client) {
      setMachine(null)
      setLoading(false)
      return
    }
    let live = true
    setLoading(true)
    client
      .send("terminal", "machine", { workspaceId })
      .then((answer) => {
        if (live) setMachine((answer as MachineAnswer | null)?.machine ?? null)
      })
      .catch(() => {
        if (live) setMachine(null)
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [workspaceId, client, nonce])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  return {
    appId: machine?.appId ?? null,
    mcaId: machine?.mcaId ?? null,
    status: machine?.status ?? null,
    loading,
    reload,
  }
}
