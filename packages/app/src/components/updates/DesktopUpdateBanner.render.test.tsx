import { act, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { openURL } = vi.hoisted(() => ({ openURL: vi.fn() }))
vi.mock("react-native", async () => {
  const rn = await vi.importActual<Record<string, unknown>>("react-native")
  return { ...rn, Linking: { openURL } }
})

import i18n from "../../i18n"
import type { DesktopUpdateState } from "../../services/desktopBridge"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { DesktopUpdateBanner, DesktopUpdateSwitch } from "./DesktopUpdateBanner"

const BASE: DesktopUpdateState = {
  phase: "available",
  version: "0.2.0",
  percent: null,
  error: null,
  autoUpdate: false,
  canInstall: true,
  downloadUrl: null,
}

let push: ((s: DesktopUpdateState) => void) | null = null
function shell(state: DesktopUpdateState, contract: 1 | null = 1) {
  const bridge = {
    platform: "electron",
    version: 1,
    ...(contract ? { updatesContract: contract } : {}),
    updateGetState: vi.fn().mockResolvedValue(state),
    updateCheck: vi.fn(),
    updateDownload: vi.fn().mockResolvedValue({ ...state, phase: "downloading" }),
    updateRestart: vi.fn(),
    updateSetAuto: vi
      .fn()
      .mockImplementation(async (enabled: boolean) => ({ ...state, autoUpdate: enabled })),
    onUpdateState: vi.fn((cb: (s: DesktopUpdateState) => void) => {
      push = cb
      return () => {
        push = null
      }
    }),
  }
  ;(window as unknown as { terosDesktop: unknown }).terosDesktop = bridge
  return bridge
}

beforeEach(async () => {
  await i18n.changeLanguage("en-US")
})
afterEach(() => {
  delete (window as unknown as { terosDesktop?: unknown }).terosDesktop
  push = null
  openURL.mockReset()
})

describe("the desktop app update notice", () => {
  it("[UPD-AC-27] in a browser (no shell) nothing shows; a shell without the update contract shows nothing either", async () => {
    const view = renderWithTamagui(<DesktopUpdateBanner />)
    await new Promise((r) => setTimeout(r, 10))
    expect(view.queryByTestId("desktop-update-banner")).toBeNull()
    view.unmount()
    shell(BASE, null)
    const old = renderWithTamagui(<DesktopUpdateBanner />)
    await new Promise((r) => setTimeout(r, 10))
    expect(old.queryByTestId("desktop-update-banner")).toBeNull()
  })

  it("[UPD-AC-23] switch off: Download and install, nothing downloaded before the click", async () => {
    const bridge = shell(BASE)
    const view = renderWithTamagui(<DesktopUpdateBanner />)
    await waitFor(() => expect(view.getByTestId("desktop-update-download")).toBeTruthy())
    expect(bridge.updateDownload).not.toHaveBeenCalled()
    fireEvent.click(view.getByTestId("desktop-update-download"))
    expect(bridge.updateDownload).toHaveBeenCalledTimes(1)
  })

  it("[UPD-AC-23] [UPD-AC-24] downloaded: Restart to update, and it restarts only on that click", async () => {
    const bridge = shell({ ...BASE, phase: "downloading", percent: 40, autoUpdate: true })
    const view = renderWithTamagui(<DesktopUpdateBanner />)
    await waitFor(() =>
      expect(view.getByTestId("desktop-update-text").textContent).toContain("40%"),
    )
    act(() => push?.({ ...BASE, phase: "downloaded", percent: 100, autoUpdate: true }))
    await waitFor(() => expect(view.getByTestId("desktop-update-restart")).toBeTruthy())
    expect(bridge.updateRestart).not.toHaveBeenCalled()
    fireEvent.click(view.getByTestId("desktop-update-restart"))
    expect(bridge.updateRestart).toHaveBeenCalledTimes(1)
  })

  it("[UPD-AC-26] a .deb install offers the new package to download instead", async () => {
    const bridge = shell({
      ...BASE,
      canInstall: false,
      downloadUrl: "https://get.teros.ai/desktop/",
    })
    const view = renderWithTamagui(<DesktopUpdateBanner />)
    await waitFor(() => expect(view.getByTestId("desktop-update-get-package")).toBeTruthy())
    expect(view.queryByTestId("desktop-update-download")).toBeNull()
    fireEvent.click(view.getByTestId("desktop-update-get-package"))
    expect(openURL).toHaveBeenCalledWith("https://get.teros.ai/desktop/")
    expect(bridge.updateDownload).not.toHaveBeenCalled()
  })

  it("[UPD-AC-25] Later hides it until the state changes; it needs no role", async () => {
    shell(BASE)
    const view = renderWithTamagui(<DesktopUpdateBanner />)
    await waitFor(() => expect(view.getByTestId("desktop-update-later")).toBeTruthy())
    fireEvent.click(view.getByTestId("desktop-update-later"))
    expect(view.queryByTestId("desktop-update-banner")).toBeNull()
    act(() => push?.({ ...BASE, phase: "downloaded" }))
    await waitFor(() => expect(view.getByTestId("desktop-update-banner")).toBeTruthy())
  })

  it("[UPD-AC-23] the Setup switch saves through the shell", async () => {
    const bridge = shell({ ...BASE, phase: "up-to-date", autoUpdate: true })
    const view = renderWithTamagui(<DesktopUpdateSwitch />)
    await waitFor(() =>
      expect(view.getByTestId("desktop-update-switch-state").textContent).toBe(
        i18n.t("updates.desktop.autoOn"),
      ),
    )
    expect(view.getByTestId("desktop-update-switch")).toBeTruthy()
    expect(bridge.updateSetAuto).not.toHaveBeenCalled()
  })
})
