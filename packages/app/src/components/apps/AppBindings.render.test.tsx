import { fireEvent, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import "../../i18n"
import type { AppRequirementView } from "../../services/AppApi"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { AppBindings } from "./AppBindings"

const CORE = { appId: "app_core", name: "teros-core", mcaId: "app.teros.core" }
const AGENTS: AppRequirementView = {
  name: "agents",
  tools: ["list-agents"],
  optional: true,
  suggest: "app.teros.core",
  binding: null,
  candidates: [CORE],
}

function show(requirement: AppRequirementView, canManage = true) {
  const on = { onBind: vi.fn(), onUnbind: vi.fn(), onOpenCatalog: vi.fn() }
  renderWithTamagui(
    <AppBindings requirements={[requirement]} canManage={canManage} saving={null} {...on} />,
  )
  return on
}

describe("AASTN-REQ-15 — linked apps", () => {
  it("[AASTN-AC-25] offers the only candidate without choosing it, and sends the chosen one", () => {
    const on = show(AGENTS)
    const option = screen.getByTestId("app-binding-agents-app_core")
    expect(option.getAttribute("aria-selected")).not.toBe("true")
    expect(on.onBind).not.toHaveBeenCalled()
    expect(screen.queryByTestId("app-binding-agents-unbind")).toBeNull()
    fireEvent.click(option)
    expect(on.onBind).toHaveBeenCalledWith("agents", "app_core")
  })

  it("[AASTN-AC-25] a broken link says why and which app, with no other one shown as chosen", () => {
    const on = show({
      ...AGENTS,
      binding: { targetAppId: "app_old", target: null, problem: "target_missing" },
    })
    expect(screen.getByTestId("app-binding-agents-problem").textContent).toContain(
      "app_old is no longer installed.",
    )
    expect(screen.getByTestId("app-binding-agents-app_core").getAttribute("aria-selected")).not.toBe("true")
    fireEvent.click(screen.getByTestId("app-binding-agents-unbind"))
    expect(on.onUnbind).toHaveBeenCalledWith("agents")
  })

  it("[AASTN-AC-25] who cannot manage the app sees the link and cannot change it", () => {
    const on = show({ ...AGENTS, binding: { targetAppId: "app_core", target: CORE, problem: null } }, false)
    fireEvent.click(screen.getByTestId("app-binding-agents-app_core"))
    expect(on.onBind).not.toHaveBeenCalled()
    expect(screen.queryByTestId("app-binding-agents-unbind")).toBeNull()
  })

  it("[AASTN-AC-25] with no candidate it leads to the recommended app, and installs nothing", () => {
    const on = show({ ...AGENTS, suggestName: "Teros Core for apps", candidates: [] })
    expect(screen.getByText(/Teros Core for apps does\./)).toBeTruthy()
    expect(screen.queryByText(/app\.teros\.core/)).toBeNull()
    fireEvent.click(screen.getByTestId("app-binding-agents-install"))
    expect(screen.getByTestId("app-binding-agents-install").textContent).toContain("Install Teros Core for apps")
    expect(on.onOpenCatalog).toHaveBeenCalledWith("app.teros.core")
  })

  it("[AASTN-AC-25] without a requirement suggestion it offers the catalog", () => {
    const on = show({ ...AGENTS, suggest: undefined, candidates: [] })
    fireEvent.click(screen.getByText("Explore catalog"))
    expect(on.onOpenCatalog).toHaveBeenCalledWith(undefined)
  })
})
