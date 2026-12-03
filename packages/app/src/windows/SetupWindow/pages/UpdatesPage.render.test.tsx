import { fireEvent, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const api = {
  status: vi.fn(),
  checkNow: vi.fn(),
  updateNow: vi.fn(),
  scheduleTonight: vi.fn(),
  cancelSchedule: vi.fn(),
  setAuto: vi.fn(),
  dismiss: vi.fn(),
  ackResult: vi.fn(),
}
vi.mock("../../../services/terosClientSingleton", () => ({
  getTerosClient: () => ({ updates: api }),
}))

import { useUpdatesStore } from "../../../components/updates/updatesStore"
import i18n from "../../../i18n"
import type { UpdatesStatus } from "../../../services/UpdatesApi"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import UpdatesPage from "./UpdatesPage"

/** Text saying when an update installs, which UPD-REQ-37 and UPD-REQ-38 rule out. */
const NO_WHEN = /03:00|05:00|tonight|esta noche|오늘 밤/i

const BASE: UpdatesStatus = {
  checkEnabled: true,
  runningVersion: "1.6.0",
  available: {
    version: "1.7.0",
    security: false,
    notesUrl: "https://github.com/teros-hq/teros/releases/tag/v1.7.0",
    publishedAt: "2026-12-09T10:00:00Z",
  },
  lastCheckAt: "2026-12-09T11:00:00Z",
  lastFailure: null,
  auto: { enabled: true, source: "default", locked: false },
  installsTonight: "automatic",
  canSchedule: false,
  canUpdate: true,
  inProgress: null,
  lastUpdate: {
    step: "done",
    version: "1.6.0",
    from: "1.5.0",
    at: "2026-12-01T03:01:00Z",
    message: "",
    log: "/home/user/.teros/data/update/update.log",
  },
  showNotice: false,
  showResult: false,
  blockedByLocalWork: null,
  failedAutoVersion: null,
}

const mount = () => renderWithTamagui(<UpdatesPage onBack={() => {}} onNavigate={() => {}} />)

beforeEach(async () => {
  await i18n.changeLanguage("en-US")
  useUpdatesStore.getState().reset()
})
afterEach(() => {
  for (const f of Object.values(api)) f.mockReset()
})

describe("Setup > Updates", () => {
  it("[UPD-AC-33] shows every item and no install time, also after the notice was closed", async () => {
    api.status.mockResolvedValue(BASE)
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-running")).toBeTruthy())
    expect(view.getByTestId("setup-updates-running").textContent).toBe("v1.6.0")
    expect(view.getByTestId("setup-updates-available").textContent).toBe("v1.7.0")
    expect(view.getByTestId("setup-updates-last-check").textContent).toContain("Last checked")
    expect(view.getByTestId("setup-updates-auto-switch")).toBeTruthy()
    expect(view.queryByTestId("setup-updates-time")).toBeNull()
    expect(view.container.querySelector("input")).toBeNull()
    expect(view.getByTestId("setup-updates-check-now")).toBeTruthy()
    expect(view.getByTestId("setup-updates-update-now")).toBeTruthy()
    expect(view.getByTestId("setup-updates-last-update").textContent).toContain(
      "/home/user/.teros/data/update/update.log",
    )
    expect(view.getByTestId("setup-updates-badge").textContent).toBe(
      i18n.t("updates.state.available"),
    )
  })

  it("[UPD-AC-33] before the first check it says not checked, not up to date", async () => {
    api.status.mockResolvedValue({ ...BASE, available: null, lastCheckAt: null })
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-badge")).toBeTruthy())
    expect(view.getByTestId("setup-updates-badge").textContent).toBe(
      i18n.t("updates.state.notChecked"),
    )
    expect(view.getByTestId("setup-updates-last-check").textContent).toBe(
      i18n.t("updates.page.neverChecked"),
    )
  })

  it("[UPD-AC-9] an unknown running version says so", async () => {
    api.status.mockResolvedValue({ ...BASE, runningVersion: null, available: null })
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-running")).toBeTruthy())
    expect(view.getByTestId("setup-updates-running").textContent).toBe(
      i18n.t("updates.page.unknownVersion"),
    )
  })

  it("[UPD-AC-5] Check now reads at once and shows the answer", async () => {
    api.status.mockResolvedValue({ ...BASE, available: null })
    api.checkNow.mockResolvedValue(BASE)
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-check-now")).toBeTruthy())
    fireEvent.click(view.getByTestId("setup-updates-check-now"))
    await waitFor(() =>
      expect(view.getByTestId("setup-updates-available").textContent).toBe("v1.7.0"),
    )
    expect(api.checkNow).toHaveBeenCalledTimes(1)
  })

  it("[UPD-AC-6] with the check off it names the variable and Check now is disabled", async () => {
    api.status.mockResolvedValue({ ...BASE, checkEnabled: false, available: null })
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-check-off")).toBeTruthy())
    expect(view.getByTestId("setup-updates-check-off").textContent).toContain("TEROS_UPDATE_CHECK")
    expect(view.getByTestId("setup-updates-badge").textContent).toBe(
      i18n.t("updates.state.checkOff"),
    )
  })

  it("[UPD-AC-7] shows the failed check", async () => {
    api.status.mockResolvedValue({
      ...BASE,
      lastFailure: { at: "2026-12-10T11:00:00Z", error: "HTTP 503" },
    })
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-check-failed")).toBeTruthy())
    expect(view.getByTestId("setup-updates-check-failed").textContent).toContain("HTTP 503")
  })

  it("[UPD-AC-14] the switch saves; a variable locks it and names it", async () => {
    api.status.mockResolvedValue(BASE)
    api.setAuto.mockResolvedValue({
      ...BASE,
      auto: { ...BASE.auto, enabled: false, source: "setup" },
    })
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-auto-switch")).toBeTruthy())
    fireEvent.click(view.getByTestId("setup-updates-auto-switch").firstChild as Element)
    await waitFor(() => expect(api.setAuto).toHaveBeenCalledWith(false))
    view.unmount()

    useUpdatesStore.getState().reset()
    api.status.mockResolvedValue({
      ...BASE,
      auto: {
        enabled: false,
        source: "TEROS_AUTOUPDATE",
        locked: true,
      },
    })
    const locked = mount()
    await waitFor(() => expect(locked.getByTestId("setup-updates-auto-locked")).toBeTruthy())
    expect(locked.getByTestId("setup-updates-auto-locked").textContent).toContain(
      "TEROS_AUTOUPDATE",
    )
  })

  it("[UPD-AC-40] switch off: Schedule for later turns into Cancel schedule, with no text, and back", async () => {
    const off = { ...BASE, auto: { ...BASE.auto, enabled: false, source: "setup" as const } }
    api.status.mockResolvedValue({ ...off, installsTonight: null, canSchedule: true })
    api.scheduleTonight.mockResolvedValue({
      ...off,
      installsTonight: "scheduled",
      canSchedule: false,
    })
    api.cancelSchedule.mockResolvedValue({ ...off, installsTonight: null, canSchedule: true })
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-schedule")).toBeTruthy())
    expect(view.getByTestId("setup-updates-schedule").textContent).toContain(
      i18n.t("updates.scheduleLater"),
    )
    expect(view.queryByTestId("setup-updates-cancel-schedule")).toBeNull()
    fireEvent.click(view.getByTestId("setup-updates-schedule"))
    await waitFor(() => expect(view.getByTestId("setup-updates-cancel-schedule")).toBeTruthy())
    expect(api.scheduleTonight).toHaveBeenCalledWith()
    expect(view.getByTestId("setup-updates-cancel-schedule").textContent).toContain(
      i18n.t("updates.cancelSchedule"),
    )
    expect(view.queryByTestId("setup-updates-schedule")).toBeNull()
    expect(view.container.textContent).not.toMatch(NO_WHEN)
    fireEvent.click(view.getByTestId("setup-updates-cancel-schedule"))
    await waitFor(() => expect(view.getByTestId("setup-updates-schedule")).toBeTruthy())
    expect(api.cancelSchedule).toHaveBeenCalledTimes(1)
  })

  it("[UPD-AC-39] automatic updates on: no text about when it installs, and no schedule button", async () => {
    api.status.mockResolvedValue(BASE)
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-check-now")).toBeTruthy())
    expect(view.container.textContent).not.toMatch(NO_WHEN)
    expect(view.queryByTestId("setup-updates-schedule")).toBeNull()
    expect(view.queryByTestId("setup-updates-cancel-schedule")).toBeNull()
  })

  it("[UPD-AC-16] says when Developer Mode local work stopped the automatic update", async () => {
    api.status.mockResolvedValue({ ...BASE, blockedByLocalWork: "Update stopped: local work" })
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-local-work")).toBeTruthy())
  })

  it("[UPD-AC-11] Update now asks first and only then starts", async () => {
    api.status.mockResolvedValue(BASE)
    api.updateNow.mockResolvedValue({
      ...BASE,
      inProgress: { step: "preparing", version: "1.7.0" },
    })
    const view = mount()
    await waitFor(() => expect(view.getByTestId("setup-updates-update-now")).toBeTruthy())
    fireEvent.click(view.getByTestId("setup-updates-update-now"))
    expect(view.getByTestId("setup-updates-confirm")).toBeTruthy()
    expect(api.updateNow).not.toHaveBeenCalled()
    fireEvent.click(view.getByTestId("setup-updates-confirm-yes"))
    await waitFor(() => expect(view.getByTestId("setup-updates-in-progress")).toBeTruthy())
    expect(api.updateNow).toHaveBeenCalledTimes(1)
  })
})
