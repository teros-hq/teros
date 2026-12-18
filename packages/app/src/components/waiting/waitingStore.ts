/**
 * What waits for the person, kept up to date while something on screen shows
 * it: the sidebar, Home and the window read the same list (WAIT-REQ-8).
 */
import type { WaitingItem } from "@teros/shared"
import { useEffect } from "react"
import { create } from "zustand"
import { getTerosClient } from "../../services/terosClientSingleton"
import { storeRegistry } from "../../store/session/StoreRegistry"

interface Feed {
  /** Null until the first read. */
  items: WaitingItem[] | null
  failed: boolean
}

interface WaitingState {
  feeds: Record<string, Feed>
  /** How many wait in each workspace of the person, without its terminals. */
  counts: Record<string, number>
}

const EMPTY: Feed = { items: null, failed: false }
const useStore = create<WaitingState>(() => ({ feeds: {}, counts: {} }))

/** Something that may have added an item, or taken one away. */
const EVENTS = [
  "connected",
  "decision.changed",
  "app-request.changed",
  "user_pending_permissions_changed",
  "channel_list_status",
  "todo_node_changed",
] as const
const DEBOUNCE_MS = 250
/** For what says nothing when it changes. */
const POLL_MS = 60_000

const watched = new Map<string, number>()
const lastRead = new Map<string, number>()
let countsWatched = 0
let reads = 0
let timer: ReturnType<typeof setTimeout> | null = null
let unwire: (() => void) | null = null

async function load(workspaceId: string): Promise<void> {
  const read = ++reads
  lastRead.set(workspaceId, read)
  const done = (feed: (now: Feed) => Feed) => {
    // A later read already answered.
    if (lastRead.get(workspaceId) !== read) return
    useStore.setState((s) => ({
      feeds: { ...s.feeds, [workspaceId]: feed(s.feeds[workspaceId] ?? EMPTY) },
    }))
  }
  try {
    const { items } = await getTerosClient().waiting.list(workspaceId)
    done(() => ({ items, failed: false }))
  } catch (e) {
    console.error("[waiting] could not load", workspaceId, e)
    done((now) => ({ ...now, failed: true }))
  }
}
async function loadCounts(): Promise<void> {
  try {
    useStore.setState({ counts: (await getTerosClient().waiting.counts()).counts })
  } catch (e) {
    console.error("[waiting] could not count", e)
  }
}

function loadAll(): void {
  for (const id of watched.keys()) void load(id)
  if (countsWatched) void loadCounts()
}

/** Read again soon: several events of one change are one read. */
export function refreshWaiting(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(loadAll, DEBOUNCE_MS)
}

function wire(): void {
  if (unwire) return
  const client = getTerosClient()
  const subscribe = () => {
    // The events of the tasks only arrive to who asks for them.
    client.app.subscribeTodo().catch(() => {})
  }
  subscribe()
  client.on("connected", subscribe)
  for (const event of EVENTS) client.on(event, refreshWaiting)
  const poll = setInterval(() => {
    if (typeof document === "undefined" || !document.hidden) loadAll()
  }, POLL_MS)
  unwire = () => {
    client.off("connected", subscribe)
    for (const event of EVENTS) client.off(event, refreshWaiting)
    clearInterval(poll)
    if (timer) clearTimeout(timer)
    unwire = null
  }
}

const unwireIfIdle = () => {
  if (!watched.size && !countsWatched) unwire?.()
}

function watch(workspaceId: string): () => void {
  wire()
  const before = watched.get(workspaceId) ?? 0
  watched.set(workspaceId, before + 1)
  if (!before) void load(workspaceId)
  return () => {
    const left = (watched.get(workspaceId) ?? 1) - 1
    if (left) watched.set(workspaceId, left)
    else {
      watched.delete(workspaceId)
      lastRead.delete(workspaceId)
      // Nobody keeps it up to date any more: the next one reads it again.
      useStore.setState((s) => {
        const { [workspaceId]: _, ...feeds } = s.feeds
        return { feeds }
      })
    }
    unwireIfIdle()
  }
}

function watchCounts(): () => void {
  wire()
  if (!countsWatched++) void loadCounts()
  return () => {
    countsWatched--
    unwireIfIdle()
  }
}

/** The items of a workspace, without its terminals. @spec WAIT-REQ-1 */
export function useWaitingFeed(workspaceId: string | null | undefined): Feed {
  useEffect(() => (workspaceId ? watch(workspaceId) : undefined), [workspaceId])
  return useStore((s) => (workspaceId ? s.feeds[workspaceId] : undefined) ?? EMPTY)
}

/** @spec WAIT-REQ-8 */
export function useServerCounts(): Record<string, number> {
  useEffect(watchCounts, [])
  return useStore((s) => s.counts)
}

storeRegistry.register("waiting", {
  resetSession: () => useStore.setState({ feeds: {}, counts: {} }, true),
})
