import { describe, expect, it } from "bun:test"
import { isOriginAllowed } from "../../src/lib/http-security"
import { upgradeCookieToken } from "../../src/lib/session-cookie"

const upgrade = (headers: Record<string, string>) => ({ headers: { host: "localhost:10001", cookie: "teros_session=tok123", ...headers } }) as any
const ALLOWED = ["http://localhost:10002"]

describe("WebSocket cookie sign-in and the page's origin", () => {
  it("the app's own web origin, the backend's own origin and clients without an Origin keep the cookie", () => {
    expect(upgradeCookieToken(upgrade({ origin: "http://localhost:10002" }), ALLOWED, false)).toBe("tok123")
    expect(upgradeCookieToken(upgrade({ origin: "http://localhost:10001" }), ALLOWED, false)).toBe("tok123")
    expect(upgradeCookieToken(upgrade({}), ALLOWED, false)).toBe("tok123")
    expect(upgradeCookieToken(upgrade({ origin: "https://anything.example" }), ["*"], false)).toBe("tok123")
  })

  it("a page on another origin of the same site does not get the person's session on self-hosted", () => {
    expect(upgradeCookieToken(upgrade({ origin: "http://localhost:8081" }), ALLOWED, false)).toBeNull()
    expect(upgradeCookieToken(upgrade({ origin: "https://evil.example" }), ALLOWED, false)).toBeNull()
    expect(upgradeCookieToken(upgrade({ origin: "null" }), ALLOWED, false)).toBeNull()
  })

  it("the cloud takes the cookie from every upgrade, as origin/dev does", () => {
    expect(upgradeCookieToken(upgrade({ origin: "http://localhost:8081" }), ALLOWED, true)).toBe("tok123")
    expect(upgradeCookieToken(upgrade({ origin: "https://evil.example" }), ALLOWED, true)).toBe("tok123")
    expect(upgradeCookieToken(upgrade({}), ALLOWED, true)).toBe("tok123")
    expect(upgradeCookieToken({ headers: { origin: "https://evil.example" } } as any, ALLOWED, true)).toBeNull()
  })

  it("on self-hosted the allowlist decision is the HTTP one (isOriginAllowed), plus the backend's own host", () => {
    const origins = ["http://localhost:10002", "http://localhost:10002/", "HTTP://LOCALHOST:10002", "http://localhost:10001", "https://evil.example", "null"]
    for (const allow of [ALLOWED, ["*"], []]) {
      for (const origin of origins) {
        const sameHost = origin === "http://localhost:10001"
        const expected = isOriginAllowed(origin, undefined, allow) || sameHost
        expect(upgradeCookieToken(upgrade({ origin }), allow, false) !== null).toBe(expected)
      }
    }
  })
})
