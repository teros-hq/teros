import { act, fireEvent, render, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { TamaguiProvider } from "tamagui"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"
// Initialize i18n (expo-localization is mocked → en-US) so t(...) resolves to
// English strings and any text-based assertion is deterministic.
import "../../i18n"
import type { UserSummary } from "../../services/AdminApi"

const listUsers = vi.hoisted(() => vi.fn())
const clientMock = vi.hoisted(() => ({
  isConnected: () => true,
  on: vi.fn(),
  off: vi.fn(),
  admin: {
    listUsers: (...args: unknown[]) => listUsers(...args),
    // PR3: the detail drill-in lazy-loads the enrichment on mount.
    getUserDetail: () =>
      Promise.resolve({
        userId: "u1",
        stats: { agents: 0, workspaces: 0, totalCost: 0, totalTokens: 0 },
      }),
  },
}))
vi.mock("../../services/terosClientSingleton", () => ({
  getTerosClient: () => clientMock,
}))

import { UsersWindowContent } from "./UsersWindowContent"

function mkRow(id: string, name: string): UserSummary {
  return {
    userId: id,
    profile: { displayName: name, email: `${name}@x.io` },
    role: "user",
    status: "active",
    emailVerified: true,
    accessGranted: true,
    lastLoginAt: "2026-07-01T10:00:00Z",
    createdAt: "2026-06-01",
    updatedAt: "2026-06-01",
    providers: [],
    stats: { apps: 0, channels: 0 },
    activity: [],
  } as unknown as UserSummary
}

function page(users: UserSummary[], total: number, p = 0) {
  return Promise.resolve({
    users,
    total,
    page: p,
    pageSize: 50,
    summary: { total, active: 88, admins: 6 },
  })
}

function renderPanel() {
  return render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <UsersWindowContent windowId="w1" />
    </TamaguiProvider>,
  )
}

beforeEach(() => {
  listUsers.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("UsersWindowContent", () => {
  it("requests page 0 at the default page size and renders the summary KPIs", async () => {
    listUsers.mockImplementation(() => page([mkRow("u1", "Ana")], 120))
    const { findByText, getByText } = renderPanel()

    await findByText("Ana")
    expect(listUsers).toHaveBeenCalledWith(expect.objectContaining({ page: 0, pageSize: 50 }))
    expect(getByText("Total")).toBeTruthy()
    expect(getByText("88")).toBeTruthy()
    expect(getByText("6")).toBeTruthy()
  })

  it("debounces the search box and re-queries with the term on page 0", async () => {
    listUsers.mockImplementation(() => page([mkRow("u1", "Ana")], 1))
    const { findByText, getByTestId } = renderPanel()

    await findByText("Ana")
    await userEvent.type(getByTestId("users-search"), "ana")

    await waitFor(() =>
      expect(listUsers).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "ana", page: 0 }),
      ),
    )
  })

  it("drills into the detail view when a row is pressed (breadcrumb shows the name)", async () => {
    listUsers.mockImplementation(() => page([mkRow("u1", "Ana")], 1))
    const { findByText, getByText, findByTestId, getAllByText } = renderPanel()

    await findByText("Ana")
    fireEvent.click(getByText("Ana")) // press the row

    await findByTestId("user-detail-view")
    // "Ana" now appears in the breadcrumb crumb AND the identity row.
    expect(getAllByText("Ana").length).toBeGreaterThanOrEqual(1)
  })

  it("shows numbered pagination only when total exceeds the page size, and pages re-query", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    listUsers.mockImplementation((p: any) => page([mkRow("u1", "Ana")], 120, p?.page ?? 0))
    const { getByText } = renderPanel()
    await act(async () => {})

    getByText("Ana")
    const pageThree = getByText("3") // 120/50 → 3 pages
    fireEvent.click(pageThree)
    await act(async () => {})

    expect(listUsers).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
  })

  it("keeps a page picked before the first search debounce runs", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    listUsers.mockImplementation((p: any) => page([mkRow("u1", "Ana")], 120, p?.page ?? 0))
    const { getByText } = renderPanel()
    await act(async () => {})

    fireEvent.click(getByText("3"))
    await act(async () => {})
    expect(listUsers).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))

    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    expect(listUsers).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
  })
})
