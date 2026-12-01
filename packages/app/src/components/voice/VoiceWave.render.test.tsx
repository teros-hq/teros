import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { VoiceWave } from "./VoiceWave.web"

describe("VoiceWave — the recorder's live line (motion piece «Nota de voz»)", () => {
  it("draws three strokes — white, Mint/200 and lilac — held still at the ends", () => {
    const { getByTestId } = render(<VoiceWave level={0.6} />)
    const paths = getByTestId("voice-wave").querySelectorAll("path")
    expect(paths).toHaveLength(3)
    expect(Array.from(paths).map((p) => p.getAttribute("stroke"))).toEqual([
      "#FFFFFF",
      "#1EFFCE",
      "#E7DCFF",
    ])
    // The window function pins both ends to the middle line.
    for (const p of Array.from(paths)) {
      const d = p.getAttribute("d") ?? ""
      expect(d.startsWith("M0.0 15.00")).toBe(true)
      expect(d.endsWith("L200.0 15.00")).toBe(true)
    }
  })
})
