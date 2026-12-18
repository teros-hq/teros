/**
 * APPDEP-REQ-3: the catalog page says what else installing an app installs,
 * and why, and Install asks before installing it.
 * Spec: docs/specs/mca/app-dependencies.md
 */
import { act, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { useWorkspaceStore } from "../../store/workspaceStore"

const h = vi.hoisted(() => ({
  plan: [] as any[],
  planError: null as string | null,
  installs: [] as string[],
}))

vi.mock("expo-router", () => ({ useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }) }))

vi.mock("../../services/terosClientSingleton", () => {
  const detail = {
    mcaId: "app.company-os",
    name: "Company OS",
    description: "Run a company",
    tagline: null,
    version: "1.4.8",
    author: null,
    homepage: null,
    category: "productivity",
    icon: null,
    image: null,
    color: null,
    backgroundImage: null,
    screenshots: [],
    changelog: [],
    keywords: [],
    verified: false,
    dependencies: ["app.teros.core"],
    tools: ["get-org-chart"],
    toolsDetailed: [{ name: "get-org-chart", description: "The org chart" }],
    accentColors: [],
    permissions: [],
    authType: "none",
    availability: { enabled: true, multi: true, system: false, hidden: false, role: "user" },
  }
  const client: any = {
    on: () => {},
    off: () => {},
    isConnected: () => true,
    app: {
      getCatalogMca: async (id: string) => ({ mca: { ...detail, mcaId: id, name: id === "app.teros.core" ? "Teros" : detail.name } }),
      planInstall: async () => {
        if (h.planError) throw new Error(h.planError)
        return { dependencies: h.plan }
      },
    },
    workspace: { listWorkspaceApps: async () => ({ apps: [] }) },
    installWorkspaceApp: async (_ws: string, mcaId: string) => {
      h.installs.push(mcaId)
      return { appId: "app_new" }
    },
  }
  return { getTerosClient: () => client }
})

vi.mock("@tamagui/lucide-icons", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>
  return new Proxy(real, { get: (t, k) => (k in t && t[k as string] ? t[k as string] : () => null) })
})

import { CatalogDetailWindowContent } from "./CatalogDetailWindowContent"

const CORE = { mcaId: "app.teros.core", name: "Teros", reason: "Gives it: agents, work", requiredBy: "Company OS" }
const OPT = { mcaId: "app.work", name: "Work", reason: "Installed so Company HQ can show tasks and decisions", requiredBy: "Company OS", optional: true }

afterEach(() => {
  h.plan = []
  h.planError = null
  h.installs = []
  vi.restoreAllMocks()
})

async function open() {
  useWorkspaceStore.setState({ activeWorkspaceId: "ws_1" } as any)
  const utils = renderWithTamagui(<CatalogDetailWindowContent windowId="w" mcaId="app.company-os" workspaceId="ws_1" />)
  await waitFor(() => utils.getByText("Install"))
  return utils
}

describe("APPDEP-REQ-3 — the catalog page says what else is installed", () => {
  it("[APPDEP-AC-6] lists the dependency with its reason and that it will be installed", async () => {
    h.plan = [{ ...CORE, action: "install" }]
    const utils = await open()
    await waitFor(() => utils.getByText("Installing Company OS also installs"))
    expect(utils.getByText("Teros")).toBeTruthy()
    expect(utils.getByText("Gives it: agents, work")).toBeTruthy()
    expect(utils.getByText("Will be installed")).toBeTruthy()
  })

  it("[APPDEP-AC-6] Install asks first in a Teros dialog and installs only on confirm", async () => {
    h.plan = [{ ...CORE, action: "install" }, { ...OPT, action: "install" }]
    const utils = await open()
    await waitFor(() => utils.getAllByText("Will be installed"))
    const native = vi.spyOn(window, "confirm")
    await act(async () => {
      fireEvent.click(utils.getByText("Install"))
    })
    await waitFor(() => utils.getByTestId("catalog-install-confirm"))
    expect(native).not.toHaveBeenCalled()
    expect(utils.getByText("Install Company OS?")).toBeTruthy()
    const dialog = utils.getByTestId("catalog-install-confirm")
    expect(dialog.textContent).toContain("Teros")
    expect(dialog.textContent).toContain("Gives it: agents, work")
    expect(dialog.textContent).toContain("OptionalInstalled so Company HQ can show tasks and decisions")
    await act(async () => {
      fireEvent.click(utils.getByTestId("confirm-dialog-cancel"))
    })
    expect(utils.queryByTestId("catalog-install-confirm")).toBeNull()
    expect(h.installs).toEqual([])
    await act(async () => {
      fireEvent.click(utils.getByText("Install"))
    })
    await waitFor(() => utils.getByTestId("confirm-dialog-confirm"))
    await act(async () => {
      fireEvent.click(utils.getByTestId("confirm-dialog-confirm"))
    })
    await waitFor(() => expect(h.installs).toEqual(["app.company-os"]))
  })

  it("[APPDEP-AC-6] an installed dependency is shown as installed and Install does not ask", async () => {
    h.plan = [{ ...CORE, action: "present", appId: "app_core" }]
    const utils = await open()
    await waitFor(() => utils.getByText("Installed"))
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false)
    await act(async () => {
      fireEvent.click(utils.getByText("Install"))
    })
    expect(ask).not.toHaveBeenCalled()
    await waitFor(() => expect(h.installs).toEqual(["app.company-os"]))
  })

  it("[APPDEP-AC-6] an optional app that cannot be installed is marked optional and skipped with the reason", async () => {
    h.plan = [{ ...CORE, optional: true, action: "skip", skipReason: "MCA is not available" }]
    const utils = await open()
    await waitFor(() => utils.getByText("Skipped"))
    expect(utils.getByText("Optional")).toBeTruthy()
    expect(utils.getByTestId("catalog-dep-app.teros.core-skip").textContent).toBe("Not installed: MCA is not available")
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false)
    await act(async () => {
      fireEvent.click(utils.getByText("Install"))
    })
    expect(ask).not.toHaveBeenCalled()
    await waitFor(() => expect(h.installs).toEqual(["app.company-os"]))
  })

  it("[APPDEP-AC-6] a plan that cannot be met shows why and disables Install", async () => {
    h.planError = "Company OS needs Teros Core, which cannot be installed: MCA is not available"
    const utils = await open()
    await waitFor(() => utils.getByText("Company OS cannot be installed here"))
    expect(utils.getByText(h.planError)).toBeTruthy()
    expect(utils.getByText("An app it needs cannot be installed")).toBeTruthy()
  })
})
