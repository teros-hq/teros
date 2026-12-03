import { act, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { api, openURL } = vi.hoisted(() => ({
  api: {
    status: vi.fn(),
    checkNow: vi.fn(),
    updateNow: vi.fn(),
    scheduleTonight: vi.fn(),
    cancelSchedule: vi.fn(),
    setAuto: vi.fn(),
    dismiss: vi.fn(),
    ackResult: vi.fn(),
  },
  openURL: vi.fn(),
}))
vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => ({ updates: api }) }))
vi.mock("react-native", async () => {
  const rn = await vi.importActual<Record<string, unknown>>("react-native")
  return { ...rn, Linking: { openURL } }
})

import i18n from "../../i18n"
import type { UpdatesStatus } from "../../services/UpdatesApi"
import { useAuthStore } from "../../store/authStore"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { UpdateBanner } from "./UpdateBanner"
import { mayUseUpdates, useUpdatesStore } from "./updatesStore"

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
  lastUpdate: null,
  showNotice: true,
  showResult: false,
  blockedByLocalWork: null,
  failedAutoVersion: null,
}

function signIn(role: string, edition: "self-hosted" | "cloud" = "self-hosted") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.test", name: "Ada", role, edition } as never,
  })
}

beforeEach(async () => {
  await i18n.changeLanguage("en-US")
  useUpdatesStore.getState().reset()
})
afterEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  openURL.mockReset()
  useAuthStore.setState({ user: null } as never)
})

describe("the update notice", () => {
  it("[UPD-AC-10] a user who is not a system admin, or a cloud user, sees nothing and asks nothing", async () => {
    expect(mayUseUpdates({ role: "user", edition: "self-hosted" })).toBe(false)
    expect(mayUseUpdates({ role: "super", edition: "cloud" })).toBe(false)
    expect(mayUseUpdates({ role: "admin", edition: "self-hosted" })).toBe(true)
    signIn("user")
    const view = renderWithTamagui(<UpdateBanner />)
    await new Promise((r) => setTimeout(r, 20))
    expect(view.queryByTestId("update-banner")).toBeNull()
    expect(api.status).not.toHaveBeenCalled()
  })

  it("[UPD-AC-11] an admin sees the version, the notes link, Update now and close; the security mark when set", async () => {
    signIn("super")
    api.status.mockResolvedValue({ ...BASE, available: { ...BASE.available!, security: true } })
    const view = renderWithTamagui(<UpdateBanner />)
    await waitFor(() => expect(view.getByTestId("update-banner")).toBeTruthy())
    expect(view.getByTestId("update-banner-title").textContent).toBe(
      i18n.t("updates.banner.available", { version: "1.7.0" }),
    )
    expect(view.getByTestId("update-banner-security")).toBeTruthy()
    fireEvent.click(view.getByTestId("update-banner-notes"))
    expect(openURL).toHaveBeenCalledWith("https://github.com/teros-hq/teros/releases/tag/v1.7.0")
    expect(view.getByTestId("update-banner-update")).toBeTruthy()
    expect(view.getByTestId("update-banner-dismiss")).toBeTruthy()
  })

  it("[UPD-AC-11] Update now asks first, naming the restart; cancel starts nothing; confirm starts and shows progress", async () => {
    signIn("admin")
    api.status.mockResolvedValue(BASE)
    const view = renderWithTamagui(<UpdateBanner />)
    await waitFor(() => expect(view.getByTestId("update-banner-update")).toBeTruthy())
    fireEvent.click(view.getByTestId("update-banner-update"))
    expect(view.getByTestId("update-banner-confirm").textContent).toContain(
      i18n.t("updates.banner.confirm", { version: "1.7.0" }),
    )
    fireEvent.click(view.getByTestId("update-banner-confirm-no"))
    expect(api.updateNow).not.toHaveBeenCalled()
    expect(view.getByTestId("update-banner")).toBeTruthy()

    api.updateNow.mockResolvedValue({
      ...BASE,
      showNotice: false,
      inProgress: { step: "preparing", version: "1.7.0" },
    })
    fireEvent.click(view.getByTestId("update-banner-update"))
    fireEvent.click(view.getByTestId("update-banner-confirm-yes"))
    await waitFor(() => expect(view.getByTestId("update-banner-updating")).toBeTruthy())
    expect(api.updateNow).toHaveBeenCalledWith()
    expect(view.getByTestId("update-banner-step").textContent).toBe(
      i18n.t("updates.step.preparing"),
    )
  })

  it("[UPD-AC-39] with automatic updates on the notice says nothing about when it installs and offers no schedule", async () => {
    signIn("admin")
    api.status.mockResolvedValue(BASE)
    const view = renderWithTamagui(<UpdateBanner />)
    await waitFor(() => expect(view.getByTestId("update-banner")).toBeTruthy())
    expect(view.container.textContent).not.toMatch(NO_WHEN)
    expect(view.queryByTestId("update-banner-schedule")).toBeNull()
    expect(view.queryByTestId("update-banner-cancel-schedule")).toBeNull()
  })

  it("[UPD-AC-40] switch off: Schedule for later turns into Cancel schedule, with no text, and back", async () => {
    signIn("admin")
    const off = { ...BASE, auto: { ...BASE.auto, enabled: false, source: "setup" as const } }
    api.status.mockResolvedValue({ ...off, installsTonight: null, canSchedule: true })
    api.scheduleTonight.mockResolvedValue({
      ...off,
      installsTonight: "scheduled",
      canSchedule: false,
    })
    api.cancelSchedule.mockResolvedValue({ ...off, installsTonight: null, canSchedule: true })
    const view = renderWithTamagui(<UpdateBanner />)
    await waitFor(() => expect(view.getByTestId("update-banner-schedule")).toBeTruthy())
    expect(view.getByTestId("update-banner-schedule").textContent).toContain(
      i18n.t("updates.scheduleLater"),
    )
    expect(view.queryByTestId("update-banner-cancel-schedule")).toBeNull()
    fireEvent.click(view.getByTestId("update-banner-schedule"))
    await waitFor(() => expect(view.getByTestId("update-banner-cancel-schedule")).toBeTruthy())
    expect(api.scheduleTonight).toHaveBeenCalledWith()
    expect(view.getByTestId("update-banner-cancel-schedule").textContent).toContain(
      i18n.t("updates.cancelSchedule"),
    )
    expect(view.queryByTestId("update-banner-schedule")).toBeNull()
    expect(view.container.textContent).not.toMatch(NO_WHEN)
    fireEvent.click(view.getByTestId("update-banner-cancel-schedule"))
    await waitFor(() => expect(view.getByTestId("update-banner-schedule")).toBeTruthy())
    expect(api.cancelSchedule).toHaveBeenCalledTimes(1)
  })

  it("[UPD-AC-19] while the backend restarts the progress stays; when it answers, the result shows until acknowledged", async () => {
    signIn("super")
    api.status.mockResolvedValue({ ...BASE, inProgress: { step: "restarting", version: "1.7.0" } })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const view = renderWithTamagui(<UpdateBanner />)
      await waitFor(() => expect(view.getByTestId("update-banner-updating")).toBeTruthy())
      api.status.mockRejectedValue(new Error("Connection closed"))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(view.getByTestId("update-banner-updating")).toBeTruthy()
      const done = {
        ...BASE,
        available: null,
        showNotice: false,
        showResult: true,
        runningVersion: "1.7.0",
        lastUpdate: {
          step: "done",
          version: "1.7.0",
          from: "1.6.0",
          at: "2026-12-10T03:02:00Z",
          message: "",
          log: "/home/user/.teros/data/update/update.log",
        },
      }
      api.status.mockResolvedValue(done)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      await waitFor(() => expect(view.getByTestId("update-banner-done")).toBeTruthy())
      expect(view.getByTestId("update-banner-done").textContent).toContain(
        i18n.t("updates.banner.done", { version: "1.7.0" }),
      )
      api.ackResult.mockResolvedValue({ ...done, showResult: false })
      fireEvent.click(view.getByTestId("update-banner-ack"))
      await waitFor(() => expect(view.queryByTestId("update-banner-done")).toBeNull())
    } finally {
      vi.useRealTimers()
    }
  })

  it("[UPD-AC-19] a failed update shows its message and the log path", async () => {
    signIn("super")
    api.status.mockResolvedValue({
      ...BASE,
      showNotice: false,
      showResult: true,
      lastUpdate: {
        step: "failed",
        version: "1.7.0",
        from: "1.6.0",
        at: "x",
        message: "Could not download the images of v1.7.0",
        log: "/home/user/.teros/install-error.log",
      },
    })
    const view = renderWithTamagui(<UpdateBanner />)
    await waitFor(() => expect(view.getByTestId("update-banner-failed")).toBeTruthy())
    expect(view.getByTestId("update-banner-failed").textContent).toContain(
      "Could not download the images of v1.7.0",
    )
    expect(view.getByTestId("update-banner-log").textContent).toContain(
      "/home/user/.teros/install-error.log",
    )
  })

  it("[UPD-AC-12] close sends the version shown and hides the notice", async () => {
    signIn("super")
    api.status.mockResolvedValue(BASE)
    api.dismiss.mockResolvedValue({ ...BASE, showNotice: false })
    const view = renderWithTamagui(<UpdateBanner />)
    await waitFor(() => expect(view.getByTestId("update-banner-dismiss")).toBeTruthy())
    fireEvent.click(view.getByTestId("update-banner-dismiss"))
    await waitFor(() => expect(view.queryByTestId("update-banner")).toBeNull())
    expect(api.dismiss).toHaveBeenCalledWith("1.7.0")
  })

  it("an install that cannot update itself says to run the installer and offers no Update now", async () => {
    signIn("super")
    api.status.mockResolvedValue({ ...BASE, canUpdate: false })
    const view = renderWithTamagui(<UpdateBanner />)
    await waitFor(() => expect(view.getByTestId("update-banner")).toBeTruthy())
    expect(view.queryByTestId("update-banner-update")).toBeNull()
    expect(view.getByText(i18n.t("updates.banner.runInstaller"))).toBeTruthy()
  })
})
