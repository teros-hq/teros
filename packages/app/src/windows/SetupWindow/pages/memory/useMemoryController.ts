import type { MemoryActivateResult, MemoryService, MemoryState } from "@teros/shared"
import { useCallback, useEffect, useRef, useState } from "react"
import { getTerosClient } from "../../../../services/terosClientSingleton"
import { useSetupStore } from "../../../../store/setupStore"
import { MEMORY_FIXTURES, type MemoryFixture, type MemoryScreen } from "./fixtures"

export type Failure = Extract<MemoryActivateResult, { ok: false }>

export interface Controller {
  state: MemoryState | null
  loadError: string | null
  screen: MemoryScreen
  setScreen: (screen: MemoryScreen) => void
  failure: Failure | null
  pullError: string | null
  busy: "activate" | "deactivate" | "check" | "pull" | null
  justActivated: boolean
  recheck: (ollamaUrl?: string) => Promise<void>
  pull: (ollamaUrl?: string) => Promise<void>
  cancelPull: () => Promise<void>
  activate: (input: { service: MemoryService; accountId?: string; baseUrl?: string; apiKey?: string; model?: string; qdrantUrl?: string; qdrantApiKey?: string }) => Promise<void>
  deactivate: () => Promise<void>
}

function initialScreen(state: MemoryState): MemoryScreen {
  return state.configured ? "active" : "choose"
}

export function useMemoryController(fixture: MemoryFixture | null): Controller {
  const setStatus = useSetupStore((s) => s.setStatus)
  const [state, setState] = useState<MemoryState | null>(fixture?.state ?? null)
  const [screen, setScreen] = useState<MemoryScreen>(fixture?.screen ?? "choose")
  const [failure, setFailure] = useState<Failure | null>(fixture?.failure ?? null)
  const [pullError, setPullError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Controller["busy"]>(null)
  const [justActivated, setJustActivated] = useState(false)
  const urlRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (fixture) {
      setState(fixture.state)
      setScreen(fixture.screen)
      setFailure(fixture.failure ?? null)
      setJustActivated(false)
      return
    }
    let alive = true
    Promise.resolve()
      .then(() => getTerosClient().setup.memoryState())
      .then((s) => {
        if (!alive) return
        setState(s)
        setScreen(initialScreen(s))
      })
      .catch((err: any) => alive && setLoadError(err?.message ?? String(err)))
    return () => {
      alive = false
    }
  }, [fixture])

  const reload = useCallback(
    async (ollamaUrl?: string) => {
      if (fixture) return
      if (ollamaUrl !== undefined) urlRef.current = ollamaUrl || undefined
      setState(await getTerosClient().setup.memoryState(urlRef.current))
    },
    [fixture],
  )

  useEffect(() => {
    if (!fixture && state) void reload().catch(() => {})
  }, [screen])

  const running = state?.pull?.state === "running"
  useEffect(() => {
    if (fixture || !running) return
    const timer = setInterval(() => void reload().catch(() => {}), 1000)
    return () => clearInterval(timer)
  }, [fixture, running, reload])

  const recheck = async (ollamaUrl?: string) => {
    setBusy("check")
    try {
      await reload(ollamaUrl)
    } finally {
      setBusy(null)
    }
  }

  const pull = async (ollamaUrl?: string) => {
    if (fixture) return
    setPullError(null)
    try {
      await getTerosClient().setup.memoryPull(ollamaUrl || urlRef.current)
      await reload()
    } catch (err: any) {
      setPullError(err?.message ?? String(err))
    }
  }

  const cancelPull = async () => {
    if (fixture) return
    await getTerosClient().setup.memoryPullCancel()
    await reload()
  }

  const activate: Controller["activate"] = async (input) => {
    if (fixture) return
    setBusy("activate")
    setFailure(null)
    try {
      const out = await getTerosClient().setup.memoryActivate(input)
      if (out.ok) {
        setStatus(out.status)
        setJustActivated(true)
        await reload()
        setScreen("active")
      } else {
        setFailure(out)
      }
    } catch (err: any) {
      setFailure({ ok: false, code: "failed", message: err?.message ?? String(err) })
    } finally {
      setBusy(null)
    }
  }

  const deactivate = async () => {
    if (fixture) return
    setBusy("deactivate")
    try {
      setStatus(await getTerosClient().setup.clear("memory"))
      setJustActivated(false)
      await reload()
      setScreen("choose")
    } finally {
      setBusy(null)
    }
  }

  return { state, loadError, screen, setScreen, failure, pullError, busy, justActivated, recheck, pull, cancelPull, activate, deactivate }
}

export { MEMORY_FIXTURES }
