import { describe, expect, it, vi } from "vitest"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import "../../../i18n"
import { ModelStep } from "./ModelStep"

vi.mock("../../../services/terosClientSingleton", () => ({
  getTerosClient: () => ({ provider: {} }),
}))

describe("ModelStep — Continue disabled says why", () => {
  it("[ONB-REQ-7] with no model connected, Continue is disabled and a line says how to get past the step", () => {
    const setFooterConfig = vi.fn()
    const { getByTestId } = renderWithTamagui(
      <ModelStep
        agentName="Iria"
        onComplete={() => {}}
        setFooterConfig={setFooterConfig}
        registerContinueHandler={() => {}}
      />,
    )
    expect(setFooterConfig).toHaveBeenLastCalledWith(expect.objectContaining({ continueDisabled: true }))
    const hint = getByTestId("model-step-continue-hint").textContent ?? ""
    expect(hint).toContain("No API key?")
    expect(hint).toContain("Ollama")
  })
})
