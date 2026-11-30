import { describe, expect, it, afterEach } from "vitest"
import "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { useAuthStore } from "../../store/authStore"
import { matchesModelQuery, ModelOptionRow, ModelSearchField } from "./ModelOptions"

const initialUser = useAuthStore.getState().user

afterEach(() => {
  useAuthStore.setState({ user: initialUser } as any)
})

function asEdition(edition: "self-hosted" | "cloud") {
  useAuthStore.setState({ user: { edition, role: "admin" } } as any)
}

describe("the shared model list pieces", () => {
  it("the search field appears on self-hosted only after 8 models, with the count in its placeholder", () => {
    asEdition("self-hosted")
    const eight = renderWithTamagui(<ModelSearchField count={8} value="" onChangeText={() => {}} testID="s" />)
    expect(eight.queryByTestId("s")).toBeNull()
    eight.unmount()
    const nine = renderWithTamagui(<ModelSearchField count={9} value="" onChangeText={() => {}} testID="s" />)
    expect(nine.getByTestId("s")).toBeTruthy()
    expect(nine.getByPlaceholderText(/9/)).toBeTruthy()
  })

  it("the search field never appears on the cloud", () => {
    asEdition("cloud")
    const utils = renderWithTamagui(<ModelSearchField count={40} value="" onChangeText={() => {}} testID="s" />)
    expect(utils.queryByTestId("s")).toBeNull()
  })

  it("matches on the catalogue name and on the model string", () => {
    const m = { modelId: "a", modelString: "claude-x", name: "Claude Sonnet" }
    expect(matchesModelQuery(m, "")).toBe(true)
    expect(matchesModelQuery(m, " sonnet ")).toBe(true)
    expect(matchesModelQuery(m, "CLAUDE-X")).toBe(true)
    expect(matchesModelQuery(m, "gpt")).toBe(false)
  })

  it("a discovered model is titled by the endpoint's own name, a gone one says so", () => {
    asEdition("self-hosted")
    const model = { modelId: "openai-compatible-q", modelString: "q", gone: true }
    const utils = renderWithTamagui(
      <ModelOptionRow model={model} discovered on={false} catalogTitle="catalog" catalogSub="csub" discoveredSub="dsub" />,
    )
    expect(utils.getByText("q")).toBeTruthy()
    expect(utils.queryByText("catalog")).toBeNull()
    expect(utils.queryByText("dsub")).toBeNull()
  })

  it("a catalogue model keeps the screen's own title and sub-line", () => {
    const model = { modelId: "m", modelString: "m-string" }
    const utils = renderWithTamagui(
      <ModelOptionRow model={model} discovered={false} on catalogTitle="catalog" catalogSub="csub" discoveredSub="dsub" />,
    )
    expect(utils.getByText("catalog")).toBeTruthy()
    expect(utils.getByText("csub")).toBeTruthy()
  })
})
