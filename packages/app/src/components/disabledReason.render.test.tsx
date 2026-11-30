import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fireEvent, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import "../i18n"
import { renderWithTamagui } from "../test/renderWithTamagui"
import { useAuthStore } from "../store/authStore"
import { useSetupStore } from "../store/setupStore"
import { Btn, IconBtn } from "./ui/ds"

const toast = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() }))

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/",
  useSegments: () => [],
}))

vi.mock("./Toast", async (importOriginal) => {
  const actual: any = await importOriginal()
  return { ...actual, useToast: () => toast }
})

vi.mock("../services/terosClientSingleton", () => ({
  getTerosClient: () =>
    new Proxy({} as any, {
      get: (_t, k) =>
        k === "isConnected" ? () => true : k === "on" || k === "off" ? () => {} : new Proxy(() => Promise.resolve({}), { get: () => () => Promise.resolve({}) }),
    }),
}))

const initialUser = useAuthStore.getState().user

;(globalThis as any).MediaRecorder ??= class {
  static isTypeSupported() {
    return true
  }
}

afterEach(() => {
  useAuthStore.setState({ user: initialUser } as any)
  useSetupStore.setState({ status: null, capabilities: null } as any)
  toast.info.mockClear()
})

const devMarkup = JSON.parse(readFileSync(join(__dirname, "ui/ds/Buttons.devMarkup.json"), "utf8")) as Record<string, string>

describe("Btn and IconBtn without disabledReason render what dev renders", () => {
  const cases: Record<string, React.ReactElement> = {
    btnPrimary: <Btn variant="primary" icon="plus" testID="providers-add" onPress={() => {}}>Add</Btn>,
    btnDisabled: <Btn variant="dangerSoft" size="sm" icon="trash" disabled onPress={() => {}}>Delete</Btn>,
    btnConnect: (
      <Btn variant="primary" icon="plugs-connected" testID="auth-connect" style={{ alignSelf: "flex-start" }} onPress={() => {}}>
        Connect
      </Btn>
    ),
    iconBtn: <IconBtn icon="x" plain sm danger title="Close" onPress={() => {}} />,
    iconBtnDisabled: <IconBtn icon="pencil-simple-line" plain disabled title="T" />,
  }
  for (const [name, el] of Object.entries(cases)) {
    it(name, () => {
      const r = renderWithTamagui(el)
      expect(r.container.innerHTML).toBe(devMarkup[name])
    })
  }
})

describe("disabledReason", () => {
  it("disables the button and prints the reason once, under it", () => {
    const onPress = vi.fn()
    const r = renderWithTamagui(
      <Btn testID="b" disabledReason="Only an admin can do this." onPress={onPress}>
        Add
      </Btn>,
    )
    expect(r.getByTestId("b").getAttribute("aria-disabled")).toBe("true")
    expect(r.getAllByText("Only an admin can do this.")).toHaveLength(1)
    expect(r.getByTestId("b-reason").textContent).toBe("Only an admin can do this.")
    fireEvent.click(r.getByTestId("b"))
    expect(onPress).not.toHaveBeenCalled()
  })

  it("works the same on IconBtn", () => {
    const r = renderWithTamagui(<IconBtn icon="x" testID="i" disabledReason="Needs setup." onPress={() => {}} />)
    expect(r.getByTestId("i").getAttribute("aria-disabled")).toBe("true")
    expect(r.getByTestId("i-reason").textContent).toBe("Needs setup.")
  })
})

describe("the unavailable mic", () => {
  async function composer(edition: "self-hosted" | "cloud") {
    useAuthStore.setState({ user: { edition, role: "user" } } as any)
    useSetupStore.setState({ capabilities: { voiceNotes: false } } as any)
    const { InputComposer } = await import("./InputComposer.web")
    return renderWithTamagui(<InputComposer onSend={async () => ({ success: true })} />)
  }

  it("on self-hosted is disabled, shows the reason line without hovering, and a click raises no toast", async () => {
    const r = await composer("self-hosted")
    const mic = await waitFor(() => r.getByTestId("composer-mic"))
    expect(mic.getAttribute("aria-disabled")).toBe("true")
    expect(r.getByTestId("composer-mic-reason").textContent).toBe(
      "Voice notes need a transcription service. Ask the person who runs this Teros.",
    )
    fireEvent.click(mic)
    expect(toast.info).not.toHaveBeenCalled()
  })

  it("on the cloud nothing changes: no reason line", async () => {
    const r = await composer("cloud")
    const mic = await waitFor(() => r.getByTestId("composer-mic"))
    expect(mic.getAttribute("aria-disabled")).not.toBe("true")
    expect(r.queryByTestId("composer-mic-reason")).toBeNull()
  })
})
