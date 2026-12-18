import { act } from "@testing-library/react"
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

const setNativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
const uncaught: unknown[] = []
const onError = (e: ErrorEvent) => {
  uncaught.push(e.error)
  e.preventDefault()
}

beforeEach(() => {
  uncaught.length = 0
  window.addEventListener("error", onError)
})

afterEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  window.removeEventListener("error", onError)
})

describe("fast typing in the composer", () => {
  it("keeps every letter when the keystrokes leave the browser no idle time", async () => {
    const { InputComposer } = await import("./InputComposer.web")
    const view = renderWithTamagui(<InputComposer onSend={async () => ({ success: true })} />)
    await act(async () => {})
    const field = view.getByTestId("composer-input") as HTMLTextAreaElement
    const message = "write to hello@owning.pro ".repeat(10)

    // act() would flush all pending work after each key and hide the problem.
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false
    for (const letter of message) {
      setNativeValue.call(field, field.value + letter)
      field.dispatchEvent(new Event("input", { bubbles: true }))
      // Only microtasks run between two keystrokes: React's scheduler gets no turn.
      await Promise.resolve()
      await Promise.resolve()
    }

    expect(uncaught).toEqual([])
    expect(field.value).toBe(message)
  })
})
