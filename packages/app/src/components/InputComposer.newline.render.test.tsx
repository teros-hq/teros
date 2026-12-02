import { act, fireEvent } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import "../i18n"
import { renderWithTamagui } from "../test/renderWithTamagui"

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/",
  useSegments: () => [],
}))

vi.mock("../services/terosClientSingleton", () => {
  const client = new Proxy({} as any, {
    get: (_t, k) =>
      k === "isConnected"
        ? () => true
        : k === "on" || k === "off"
          ? () => {}
          : new Proxy(() => Promise.resolve({}), { get: () => () => Promise.resolve({}) }),
  })
  return { getTerosClient: () => client }
})

;(globalThis as any).MediaRecorder ??= class {
  static isTypeSupported() {
    return true
  }
}

const frames: FrameRequestCallback[] = []

beforeEach(() => {
  frames.length = 0
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function runFrames() {
  act(() => {
    for (const cb of frames.splice(0)) cb(performance.now())
  })
}

describe("Shift+Enter in the composer", () => {
  it("keeps what the person types after the new line in order, whenever the next frame runs", async () => {
    const { InputComposer } = await import("./InputComposer.web")
    const view = renderWithTamagui(<InputComposer onSend={async () => ({ success: true })} />)
    const field = view.getByTestId("composer-input") as HTMLTextAreaElement
    const user = userEvent.setup()

    await user.click(field)
    await user.keyboard("linea uno")
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true })
    await user.keyboard("l")
    runFrames()
    await user.keyboard("inea dos")
    runFrames()

    expect(field.value).toBe("linea uno\nlinea dos")
    expect(field.selectionStart).toBe("linea uno\nlinea dos".length)
  })
})
