/**
 * ATTN-REQ-4 — the browser tab says how many conversations of the active
 * workspace wait for you: "(N) Needs you · Teros" and an amber dot on the icon,
 * both put back when nothing waits.
 */
import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) }
})

import { useChatStore } from "../store/chatStore"
import { useNavbarStore } from "../store/navbarStore"
import { useWorkspaceStore } from "../store/workspaceStore"
import { useNeedsYouDocumentSignal } from "./useNeedsYouDocumentSignal"

const DOTTED = "data:image/png;base64,DOTTED"
const ctx = {
  drawImage: vi.fn(),
  beginPath: vi.fn(),
  arc: vi.fn(),
  fill: vi.fn(),
  globalCompositeOperation: "source-over",
  fillStyle: "",
}

/** An image that loads as soon as it is given a source. */
class LoadingImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  set src(_: string) {
    queueMicrotask(() => this.onload?.())
  }
}

function setChannels(waiting: Array<[string, string]>) {
  const channels: Record<string, any> = {}
  for (const [channelId, agentId] of waiting) {
    channels[channelId] = { channelId, agentId, isTyping: false, externalActionRequested: true }
  }
  act(() => useChatStore.setState({ channels } as any))
}

const iconHrefs = () =>
  Array.from(document.querySelectorAll('link[rel~="icon"]')).map((l) => l.getAttribute("href"))

beforeEach(() => {
  vi.stubGlobal("Image", LoadingImage)
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as any)
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(DOTTED)
  document.head.innerHTML =
    '<link rel="icon" href="/favicon.ico" /><link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />'
  document.title = "Teros"
  useWorkspaceStore.setState({ activeWorkspaceId: "ws_team" } as any)
  useNavbarStore.setState({
    agents: [
      { agentId: "ag_1", name: "Bruno", workspaceId: "ws_team" },
      { agentId: "ag_2", name: "Carla", workspaceId: "ws_team" },
      { agentId: "ag_x", name: "Otto", workspaceId: "ws_other" },
    ],
  } as any)
  useChatStore.setState({ channels: {} } as any)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("useNeedsYouDocumentSignal", () => {
  it("[ATTN-AC-5] counts the waiting conversations of the active workspace in the title and dots the icon, then restores both", async () => {
    const { unmount } = renderHook(() => useNeedsYouDocumentSignal())
    expect(document.title).toBe("Teros")

    // Two of this workspace wait, one of another workspace does not count.
    setChannels([
      ["ch_1", "ag_1"],
      ["ch_2", "ag_2"],
      ["ch_x", "ag_x"],
    ])
    expect(document.title).toBe("(2) attention.documentTitle")
    await waitFor(() => expect(iconHrefs()).toEqual([DOTTED, DOTTED]))
    expect(ctx.fillStyle).toBe("#F59E0B")

    setChannels([["ch_1", "ag_1"]])
    expect(document.title).toBe("(1) attention.documentTitle")
    expect(iconHrefs()).toEqual([DOTTED, DOTTED])

    // Nothing waits: the title and the icons come back.
    setChannels([])
    expect(document.title).toBe("Teros")
    expect(iconHrefs()).toEqual(["/favicon.ico", "/icon-192.png"])

    // And unmounting while something waits puts them back too.
    setChannels([["ch_2", "ag_2"]])
    await waitFor(() => expect(iconHrefs()).toEqual([DOTTED, DOTTED]))
    unmount()
    expect(document.title).toBe("Teros")
    expect(iconHrefs()).toEqual(["/favicon.ico", "/icon-192.png"])
  })

  it("[ATTN-AC-5] only another workspace's conversations wait: the tab is left alone", () => {
    renderHook(() => useNeedsYouDocumentSignal())
    setChannels([["ch_x", "ag_x"]])
    expect(document.title).toBe("Teros")
    expect(iconHrefs()).toEqual(["/favicon.ico", "/icon-192.png"])
  })
})
