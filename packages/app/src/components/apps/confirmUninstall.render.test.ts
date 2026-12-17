/**
 * APPDEP-REQ-5: removing an app others need asks first and names them.
 * Spec: docs/specs/mca/app-dependencies.md
 */
import { describe, expect, it, vi } from "vitest"
import i18n from "../../i18n"
import { confirmUninstall } from "./confirmUninstall"

const t = i18n.t.bind(i18n) as any
const CATALOG: Record<string, string> = { "app.company-os": "Company OS", "app.teros.core": "Teros" }
const api = (dependents: Array<{ appId: string; name: string; mcaId: string }>) => ({
  listDependents: async () => ({ dependents }),
  getCatalogMca: async (mcaId: string) => ({ mca: { name: CATALOG[mcaId] } }) as any,
})

describe("APPDEP-REQ-5 — uninstalling an app others need", () => {
  it("[APPDEP-AC-5] names the apps that need it by display name and forces only after the person agrees", async () => {
    const ask = vi.fn().mockResolvedValue(true)
    const deps = [{ appId: "a", name: "company-os-2", mcaId: "app.company-os" }]
    const res = await confirmUninstall(api(deps), { appId: "c", name: "core-2", mcaId: "app.teros.core" }, t, false, ask)
    expect(ask.mock.calls[0][0].title).toBe("Uninstall Teros?")
    expect(String(ask.mock.calls[0][0].body)).toContain('Company OS needs "Teros"')
    expect(ask.mock.calls[0][0].tone).toBe("danger")
    expect(res).toEqual({ go: true, force: true })
    ask.mockResolvedValue(false)
    expect(await confirmUninstall(api(deps), { appId: "c", name: "core-2", mcaId: "app.teros.core" }, t, false, ask)).toEqual({ go: false, force: false })
  })

  it("[APPDEP-AC-5] with nothing depending on it, asks only where it always asked", async () => {
    const ask = vi.fn().mockResolvedValue(true)
    expect(await confirmUninstall(api([]), { appId: "c", name: "X" }, t, false, ask)).toEqual({ go: true, force: false })
    expect(ask).not.toHaveBeenCalled()
    expect(await confirmUninstall(api([]), { appId: "c", name: "X" }, t, true, ask)).toEqual({ go: true, force: false })
    expect(ask).toHaveBeenCalledTimes(1)
  })
})
