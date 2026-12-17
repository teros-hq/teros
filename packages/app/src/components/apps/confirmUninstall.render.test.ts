/**
 * APPDEP-REQ-5: removing an app others need asks first and names them.
 * Spec: docs/specs/mca/app-dependencies.md
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import i18n from "../../i18n"
import { confirmUninstall } from "./confirmUninstall"

const t = i18n.t.bind(i18n) as any
const api = (dependents: Array<{ appId: string; name: string; mcaId: string }>) => ({
  listDependents: async () => ({ dependents }),
})

afterEach(() => vi.restoreAllMocks())

describe("APPDEP-REQ-5 — uninstalling an app others need", () => {
  it("[APPDEP-AC-5] names the apps that need it and forces only after the person agrees", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true)
    const res = await confirmUninstall(api([{ appId: "a", name: "Company OS", mcaId: "app.company-os" }]), { appId: "c", name: "Teros Core" }, t, false)
    expect(String(ask.mock.calls[0][0])).toContain('Company OS needs "Teros Core"')
    expect(res).toEqual({ go: true, force: true })
    ask.mockReturnValue(false)
    expect(await confirmUninstall(api([{ appId: "a", name: "Company OS", mcaId: "app.company-os" }]), { appId: "c", name: "Teros Core" }, t, false)).toEqual({ go: false, force: false })
  })

  it("[APPDEP-AC-5] with nothing depending on it, asks only where it always asked", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(true)
    expect(await confirmUninstall(api([]), { appId: "c", name: "X" }, t, false)).toEqual({ go: true, force: false })
    expect(ask).not.toHaveBeenCalled()
    expect(await confirmUninstall(api([]), { appId: "c", name: "X" }, t, true)).toEqual({ go: true, force: false })
    expect(ask).toHaveBeenCalledTimes(1)
  })
})
