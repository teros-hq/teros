import { act, fireEvent, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import { HoldBtn } from "./HoldBtn"
import { HOLD_MS, holdLabel } from "./HoldBtn.types"

const hint = () => screen.queryByText(i18n.t("hold.hint"))

function setup() {
  const onHold = vi.fn()
  renderWithTamagui(
    <HoldBtn tone="send" onHold={onHold} testID="b">
      Hold to send it
    </HoldBtn>,
  )
  return { onHold, button: screen.getByTestId("b") }
}
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

describe("HoldBtn", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("[WAIT-AC-10] a short press does nothing and says how it works", async () => {
    const { onHold, button } = setup()
    fireEvent.pointerDown(button, { button: 0 })
    await wait(80)
    fireEvent.pointerUp(button)
    fireEvent.click(button)
    expect(hint()).toBeTruthy()
    await wait(5000)
    expect(onHold).not.toHaveBeenCalled()
    expect(hint()).toBeNull()
  })

  it("[WAIT-AC-10] let go before the end, or leaving it, does nothing", async () => {
    const { onHold, button } = setup()
    fireEvent.pointerDown(button, { button: 0 })
    await wait(HOLD_MS - 100)
    fireEvent.pointerUp(button)
    await wait(HOLD_MS)
    fireEvent.pointerDown(button, { button: 0 })
    await wait(600)
    fireEvent.blur(window)
    await wait(HOLD_MS * 2)
    expect(onHold).not.toHaveBeenCalled()
  })

  it("[WAIT-AC-10] held to the end it acts once", async () => {
    const { onHold, button } = setup()
    fireEvent.pointerDown(button, { button: 0 })
    await wait(HOLD_MS + 50)
    expect(onHold).toHaveBeenCalledTimes(1)
    await wait(HOLD_MS)
    fireEvent.pointerUp(button)
    await wait(HOLD_MS)
    expect(onHold).toHaveBeenCalledTimes(1)
  })

  it("[WAIT-AC-10] with the keyboard it is the same key held, and Escape cancels", async () => {
    const { onHold, button } = setup()
    fireEvent.keyDown(button, { key: " " })
    await wait(600)
    fireEvent.keyDown(button, { key: "Escape" })
    await wait(HOLD_MS)
    expect(onHold).not.toHaveBeenCalled()
    fireEvent.keyDown(button, { key: "Enter" })
    fireEvent.keyDown(button, { key: "Enter", repeat: true })
    await wait(HOLD_MS + 50)
    expect(onHold).toHaveBeenCalledTimes(1)
  })

  it("the words of the answer follow “Hold to”, and an acronym keeps its capitals", () => {
    const t = (_: string, v: { action: string }) => `Hold to ${v.action}`
    expect(holdLabel(t, "Send it")).toBe("Hold to send it")
    expect(holdLabel(t, "SMS them")).toBe("Hold to SMS them")
  })
})
