import { fireEvent, render } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { TamaguiProvider } from "tamagui"
import config from "../../tamagui.config"

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => (key === "errors.custom.key" ? "Custom text" : key), i18n: { language: "en-US" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}))
vi.mock("./ProviderErrorWidget", async () => {
  const React = await import("react")
  return {
    isProviderErrorClass: (c: unknown) => c === "capacity",
    ProviderErrorWidget: ({ errorClass }: { errorClass: string }) =>
      React.createElement("div", { "data-testid": "provider-error-widget" }, errorClass),
  }
})

import { ErrorBlock, type ErrorBlockProps } from "./ErrorBlock"

function renderError(props: ErrorBlockProps) {
  return render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <ErrorBlock {...props} />
    </TamaguiProvider>,
  )
}

describe("ErrorBlock, generic path", () => {
  it.each([
    ["llm", "errors.assistantError"],
    ["tool", "errors.toolError"],
    ["session", "errors.sessionError"],
    ["validation", "errors.validationError"],
    ["network", "errors.connectionError"],
    ["unknown", "errors.unknownError"],
  ] as const)("titles a %s error and shows the person's message", (errorType, title) => {
    const { container } = renderError({ errorType, userMessage: "Something went wrong" })
    expect(container.textContent).toContain(title)
    expect(container.textContent).toContain("Something went wrong")
  })

  it("prefers the translated i18n key of the context over the raw message", () => {
    const { container } = renderError({
      errorType: "tool",
      userMessage: "raw",
      context: { i18nKey: "errors.custom.key" },
    })
    expect(container.textContent).toContain("Custom text")
    expect(container.textContent).not.toContain("raw")
  })

  it("hands a provider error class to the provider widget", () => {
    const { getByTestId } = renderError({
      errorType: "llm",
      userMessage: "busy",
      context: { errorClass: "capacity" },
    })
    expect(getByTestId("provider-error-widget").textContent).toBe("capacity")
  })

  it("renders a plain block for an error with an unknown reason in its context", () => {
    const { container, queryByTestId } = renderError({
      errorType: "unknown",
      userMessage: "odd",
      context: { reason: "something_else" },
    })
    expect(queryByTestId("provider-error-widget")).toBeNull()
    expect(container.textContent).toContain("errors.unknownError")
  })

  it("shows the contact hint for a non-recoverable error without retry", () => {
    const { container } = renderError({
      errorType: "session",
      userMessage: "gone",
      context: { recoverable: false },
    })
    expect(container.textContent).toContain("errors.contactSupport")
  })

  it("retries on press and reveals the technical details on demand", () => {
    const onRetry = vi.fn()
    const { container, getByText } = renderError({
      errorType: "network",
      userMessage: "offline",
      technicalMessage: "ECONNRESET",
      onRetry,
    })
    expect(container.textContent).not.toContain("ECONNRESET")
    fireEvent.click(getByText("errors.showTechnicalDetails"))
    expect(container.textContent).toContain("ECONNRESET")
    fireEvent.click(getByText("common.retry"))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
