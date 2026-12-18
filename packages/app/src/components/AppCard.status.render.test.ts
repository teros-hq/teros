import { describe, expect, it } from "vitest"
import { appStatusMeta } from "./AppCard"

const t = (key: string) => key

describe("appStatusMeta", () => {
  it("[APPST-AC-1] an app that needs no credentials reads exactly like a ready one", () => {
    const ready = appStatusMeta({ status: "ready", authType: "oauth2" }, false, t)
    const notRequired = appStatusMeta({ status: "not_required", authType: "none" }, false, t)
    expect(notRequired).toEqual(ready)
    expect(notRequired).toEqual({ tone: "g", label: "apps.ready", kind: "ready" })
  })
})
