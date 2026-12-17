/**
 * A restarted Station forgets its Sessions and the Host's handshake. The next
 * tool call answered SESSION_NOT_FOUND must not stick: the pool forgets the
 * Session, initializes again, opens a new one and calls once more.
 *
 * @spec AASTN-REQ-14
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { SessionPool } from "../../src/services/agent-apps/session-pool"
import { StationRegistry } from "../../src/services/agent-apps/station-registry"

const quiet = { debug() {}, info() {}, warn() {}, error() {} }

/** A Station in memory, behind `fetch`, that can restart. */
function fakeStation() {
  const state = {
    initialized: false,
    sessions: new Set<string>(),
    next: 0,
    seen: [] as string[],
    openedAs: [] as string[],
  }
  const answer = (id: string, body: Record<string, unknown>) =>
    new Response(JSON.stringify({ id, timestamp: new Date().toISOString(), ...body }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => {
    const msg = JSON.parse(String(init?.body)) as {
      id: string
      type: string
      sessionId?: string
      tenant?: { userId: string }
    }
    state.seen.push(msg.type)
    switch (msg.type) {
      case "initialize":
        state.initialized = true
        return answer(msg.id, { type: "initialize_result", negotiatedVersion: "2.0" })
      case "session_open": {
        if (!state.initialized) {
          return answer(msg.id, {
            type: "error",
            error: { code: "INVALID_MESSAGE", message: "AppStation not initialized" },
          })
        }
        state.openedAs.push(String(msg.tenant?.userId))
        const sessionId = `s${++state.next}`
        state.sessions.add(sessionId)
        return answer(msg.id, { type: "session_opened", sessionId })
      }
      case "list_tools":
        return answer(msg.id, { type: "tools_list", tools: [] })
      case "tool_call":
        if (!msg.sessionId || !state.sessions.has(msg.sessionId)) {
          return answer(msg.id, {
            type: "error",
            error: { code: "SESSION_NOT_FOUND", message: `Session ${msg.sessionId} not found` },
          })
        }
        return answer(msg.id, { type: "tool_result", success: true, result: "ok" })
      default:
        return answer(msg.id, { type: "error", error: { code: "UNKNOWN", message: msg.type } })
    }
  }
  return {
    state,
    fetchImpl,
    restart() {
      state.initialized = false
      state.sessions.clear()
    },
  }
}

describe("SessionPool after a Station restart", () => {
  const realFetch = globalThis.fetch
  let station: ReturnType<typeof fakeStation>
  let pool: SessionPool

  beforeEach(() => {
    station = fakeStation()
    globalThis.fetch = station.fetchImpl as typeof fetch
    const host = { name: "teros", version: "test" }
    const registry = new StationRegistry({
      stations: [{ id: "local", url: "http://station.test", token: "station-token-test" }],
      host,
      capabilities: {} as never,
      pingIntervalMs: 0,
      logger: quiet,
    })
    pool = new SessionPool({ registry, host, capabilities: {} as never, cleanupIntervalMs: 0, logger: quiet })
  })

  afterEach(() => {
    pool.shutdown()
    globalThis.fetch = realFetch
  })

  const call = () => pool.callTool("app.x", "do", {}, { userId: "u", workspaceId: "w" } as never)

  it("[AASTN-AC-21] reopens the Session and calls again when the Station lost it", async () => {
    expect((await call()).success).toBe(true)
    station.restart()

    const result = await call()
    expect(result.success).toBe(true)
    expect(result.output).toBe("ok")
    // The handshake was sent again before the new Session.
    const after = station.state.seen.slice(station.state.seen.lastIndexOf("tool_call") - 4)
    expect(after).toEqual(["tool_call", "initialize", "session_open", "list_tools", "tool_call"])
    expect(pool.getAllSessions().map((s) => s.sessionId)).toEqual(["s2"])
  })

  it("[AASTN-AC-21] calls again only once: a second SESSION_NOT_FOUND is returned", async () => {
    expect((await call()).success).toBe(true)
    station.restart()
    // A Station that forgets every Session it opens.
    const opened = station.fetchImpl
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const res = await opened(url, init)
      station.state.sessions.clear()
      return res
    }) as typeof fetch

    const result = await call()
    expect(result.success).toBe(false)
    expect(result.error?.code).toBe("SESSION_NOT_FOUND")
    expect(station.state.seen.filter((t) => t === "tool_call")).toHaveLength(3)
  })

  it("[AAHOST-AC-14] [AAWORK-AC-4] each person has their own Session, and an agent's speaks for nobody", async () => {
    const as = (context: object) => pool.callTool("app.x", "do", {}, { workspaceId: "w", ...context } as never)
    await as({ userId: "ana" })
    await as({ userId: "luis" })
    await as({ userId: "ana" })
    await as({ userId: "ana", agentId: "agent_1" })
    await as({ userId: "luis", agentId: "agent_1" })
    expect(station.state.openedAs).toEqual(["ana", "luis", "system"])
  })
})
