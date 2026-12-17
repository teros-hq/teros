/**
 * The windows of Focus mode over the real tiling store and the real storage:
 * one main window, one panel, Back, and a layout of its own (FOCUS-REQ-5..8).
 * Nothing is rendered; importing the store needs the render harness's shims.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { configurePersistedDriver, STORAGE_KEYS, storage } from "../services/storage"
import { type WindowTypeDefinition, windowRegistry } from "../services/windowRegistry"
import { focusWindows } from "./focusShell"
import { useTilingStore } from "./tilingStore"
import { useUnsavedWork } from "./unsavedWork"

const TYPES = ["home", "launcher", "chat", "agents", "apps", "file-viewer", "code-editor", "terminal"]

const def = (type: string): WindowTypeDefinition => ({
  type,
  audience: "user",
  displayName: type,
  icon: (() => null) as unknown as WindowTypeDefinition["icon"],
  color: "#000000",
  getTitle: () => type,
  defaultSize: { width: 100, height: 100 },
  component: (() => null) as unknown as WindowTypeDefinition["component"],
  serialize: (props) => props,
  deserialize: (data) => data,
})

const s = () => useTilingStore.getState()
const open = (type: string, props: Record<string, unknown> = {}) => s().openWindow(type, props)!
const shown = () => {
  const { main, panel } = focusWindows(s())
  return [main?.type, panel?.type]
}

beforeEach(async () => {
  for (const type of TYPES) windowRegistry.register(def(type))
  configurePersistedDriver(() => "ws_focus_test")
  sessionStorage.clear()
  localStorage.clear()
  useUnsavedWork.setState({ windows: {} })
  await storage.remove(STORAGE_KEYS.FOCUS_LAYOUT)
  await s().setShell("advanced")
  s().resetState()
  await s().restoreFromStorage()
})
afterEach(() => {
  for (const type of TYPES) windowRegistry.unregister(type)
})

describe("each mode keeps its own layout", () => {
  it("[FOCUS-AC-3] going to Focus and back leaves Advanced as it was: windows, desktops and the saved layout", async () => {
    s().openWindow("agents", {}, { inNewTab: true })
    const apps = s().openWindow("apps", {}, { inNewTab: true })!
    s().addDesktop()
    const chat = s().openWindow("chat", { agentId: "a1" }, { inNewTab: true })!
    s().floatWindow(apps)
    await s().persistToStorage()
    const saved = JSON.stringify(await storage.get(STORAGE_KEYS.WORKSPACE_LAYOUT))
    const before = { desktops: s().desktops, index: s().activeDesktopIndex, ids: Object.keys(s().windows).sort() }

    await s().setShell("focus")
    expect(s()).toMatchObject({ shell: "focus", windows: {}, floats: {}, activeDesktopIndex: 0 })
    open("home")
    open("apps")
    await s().persistToStorage()
    expect(JSON.stringify(await storage.get(STORAGE_KEYS.WORKSPACE_LAYOUT))).toBe(saved)

    await s().setShell("advanced")
    expect(s().desktops).toEqual(before.desktops)
    expect(s().activeDesktopIndex).toBe(before.index)
    expect(Object.keys(s().windows).sort()).toEqual(before.ids)
    expect(s().windows[chat].props).toEqual({ agentId: "a1" })
    expect(Object.keys(s().floats)).toEqual([apps])

    await s().setShell("focus")
    expect(shown()).toEqual(["apps", undefined])
  })

  it("[FOCUS-AC-3] the last mode asked for wins when they change quickly, with its own windows", async () => {
    s().openWindow("agents", {}, { inNewTab: true })
    await s().persistToStorage()
    const away = s().setShell("focus")
    const back = s().setShell("advanced")
    await Promise.all([away, back])
    expect(s().shell).toBe("advanced")
    expect(Object.values(s().windows).map((w) => w.type)).toEqual(["agents"])
  })

  it("[FOCUS-AC-3] a reload in Focus restores Focus", async () => {
    await s().setShell("focus")
    open("agents")
    await s().persistToStorage()
    useTilingStore.setState({ layoutRestored: false, windows: {} })
    await s().restoreFromStorage()
    expect(s().shell).toBe("focus")
    expect(shown()).toEqual(["agents", undefined])
  })
})

describe("windows in Focus", () => {
  beforeEach(async () => {
    await s().setShell("focus")
    s().resetState()
  })

  it("[FOCUS-AC-4] a conversation takes the main place, files go beside it one at a time", () => {
    open("home")
    open("chat", { channelId: undefined, agentId: "a1" })
    expect(shown()).toEqual(["chat", undefined])
    open("file-viewer", { path: "a.md" })
    open("code-editor", { filePath: "b.ts" })
    expect(shown()).toEqual(["chat", "code-editor"])
    expect(Object.keys(s().windows)).toHaveLength(2)
    open("agents")
    expect(shown()).toEqual(["agents", undefined])
  })

  it("[FOCUS-AC-4] what is already shown is focused, and the launcher is Home", () => {
    const main = open("agents")
    const panel = open("file-viewer", { path: "a.md" })
    expect(open("agents")).toBe(main)
    expect(shown()).toEqual(["agents", "file-viewer"])
    expect(open("file-viewer", { path: "a.md" })).toBe(panel)
    expect(s().windows[panel].history).toHaveLength(1)
    open("launcher")
    expect(shown()).toEqual(["home", undefined])
  })

  it("[FOCUS-AC-4] a file opened first has Home behind it", () => {
    open("file-viewer", { path: "a.md" })
    expect(shown()).toEqual(["home", "file-viewer"])
  })

  it("[FOCUS-AC-4] a panel with unsaved changes stays", () => {
    open("home")
    const editor = open("code-editor", { filePath: "b.ts" })
    useUnsavedWork.setState({ windows: { [editor]: true } })
    open("agents")
    expect(open("file-viewer", { path: "a.md" })).toBe(editor)
    expect(s().windows[editor].props).toEqual({ filePath: "b.ts" })
    expect(shown()).toEqual(["agents", "code-editor"])
  })

  it("[FOCUS-AC-5] Back returns to the conversation a draft became", () => {
    const main = open("chat", { agentId: "a1" })
    s().updateWindowProps(main, { channelId: "ch_1" })
    open("agents")
    s().navigateBack(main)
    expect(s().windows[main]).toMatchObject({ type: "chat", props: { agentId: "a1", channelId: "ch_1" } })
  })

  it("[FOCUS-AC-5] closing the main window goes back, then Home; closing the panel leaves it alone", () => {
    const main = open("agents")
    open("apps")
    const panel = open("file-viewer", { path: "a.md" })
    s().closeWindow(panel)
    expect(shown()).toEqual(["apps", undefined])
    s().closeWindow(main)
    expect(shown()).toEqual(["agents", undefined])
    s().closeWindow(main)
    expect(shown()).toEqual(["home", undefined])
  })

  it("[FOCUS-AC-6] no desktops, splits or floating windows, whoever asks", () => {
    const main = open("agents")
    const panel = open("file-viewer", { path: "a.md" })
    const { desktops } = s()
    expect(s().addDesktop()).toBeNull()
    expect(s().floatWindow(main)).toBe(false)
    s().moveWindowToNewSplit(panel, s().windows[main].containerId, "vertical")
    s().splitActive("horizontal")
    expect(s().desktops).toBe(desktops)
    s().openWindow("apps", {}, { inNewTab: true })
    expect(shown()).toEqual(["apps", undefined])
  })
})
