/**
 * LGL-AC-2 — About Teros shows the five legal items in order, with the attribution and the
 * copyright identical in every language and taken from config/legal.ts.
 */
import i18n from "../../i18n"
import { act, render, screen } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterAll, describe, expect, it } from "vitest"
import config from "../../../tamagui.config"
import { TEROS_ATTRIBUTION, TEROS_COPYRIGHT } from "../../config/legal"
import { AboutTerosContent } from "./AboutTerosDialog"

const ORDER = ["about-attribution", "about-copyright", "about-license", "about-warranty", "about-source-code"]

function mount() {
  return render(
    <TamaguiProvider config={config} defaultTheme="light">
      <AboutTerosContent />
    </TamaguiProvider>,
  )
}

afterAll(async () => {
  await i18n.changeLanguage("en-US")
})

describe("About Teros content (LGL-REQ-3, LGL-REQ-5)", () => {
  for (const lang of ["en-US", "es-ES", "ko-KR"]) {
    it(`[LGL-AC-2] ${lang}: five items in order; attribution and copyright verbatim from config/legal.ts`, async () => {
      await act(async () => {
        await i18n.changeLanguage(lang)
      })
      const { unmount } = mount()
      const nodes = ORDER.map((id) => screen.getByTestId(id))
      for (let i = 1; i < nodes.length; i++) {
        // DOCUMENT_POSITION_FOLLOWING: each item comes after the previous one
        expect(nodes[i - 1].compareDocumentPosition(nodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      }
      expect(screen.getByTestId("about-attribution").textContent).toBe(TEROS_ATTRIBUTION)
      expect(screen.getByTestId("about-copyright").textContent).toBe(TEROS_COPYRIGHT)
      expect(screen.getByTestId("about-license").textContent).toContain("GNU Affero General Public License v3")
      expect(screen.getByTestId("about-warranty").textContent?.length).toBeGreaterThan(10)
      unmount()
    })
  }
})
