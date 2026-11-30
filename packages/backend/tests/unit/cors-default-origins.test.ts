import { describe, expect, it } from "bun:test"
import { defaultCorsAllowedOrigins } from "../../src/config"
import { withAppOrigin } from "../../src/lib/http-security"

const CLOUD_DEFAULTS = ["https://os.teros.ai", "http://localhost:8081", "http://localhost:19006"]

describe("default CORS allowlist", () => {
  it("a self-hosted install trusts only its own web app, not the cloud origin or dev servers", () => {
    const list = withAppOrigin(defaultCorsAllowedOrigins({ NODE_ENV: "production" }, false), "http://localhost:10002")
    expect(list).toEqual(["http://localhost:10002"])
  })

  it("the cloud keeps the same defaults as before", () => {
    expect(defaultCorsAllowedOrigins({ NODE_ENV: "production" }, true)).toEqual(CLOUD_DEFAULTS)
    expect(defaultCorsAllowedOrigins({}, true)).toEqual(CLOUD_DEFAULTS)
  })

  it("local development keeps the Expo dev servers", () => {
    expect(defaultCorsAllowedOrigins({ NODE_ENV: "development" }, false)).toEqual(CLOUD_DEFAULTS)
    expect(defaultCorsAllowedOrigins({}, false)).toEqual(CLOUD_DEFAULTS)
  })
})
