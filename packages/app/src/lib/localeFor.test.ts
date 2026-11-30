import { describe, expect, it } from "bun:test"
import { localeFor } from "./localeFor"

describe("localeFor", () => {
  it("self-hosted follows the language the person picked", () => {
    expect(localeFor("self-hosted", "en-US", "es")).toBe("en")
    expect(localeFor("self-hosted", "es-ES", "es")).toBe("es")
    expect(localeFor("self-hosted", "ko-KR", "es")).toBe("en")
    expect(localeFor("self-hosted", undefined, "es")).toBe("en")
  })

  it("the cloud keeps what it always showed", () => {
    expect(localeFor("cloud", "en-US", "es")).toBe("es")
    expect(localeFor("cloud", "es-ES", "es")).toBe("es")
    expect(localeFor("cloud", "en-US", "en")).toBe("en")
  })
})
