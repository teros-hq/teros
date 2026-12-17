import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, o?: { workspace?: string }) =>
        key === "invitations.bannerTitle" ? `invited to ${o?.workspace}` : key,
      i18n: { language: "en-US", changeLanguage: vi.fn() },
    }),
  }
})

type Listener = (...args: unknown[]) => void
const listeners = new Map<string, Set<Listener>>()
const workspaceApi = {
  listInvitations: vi.fn(),
  acceptInvitation: vi.fn(),
  declineInvitation: vi.fn(),
}
const fakeClient = {
  workspace: workspaceApi,
  on: (event: string, fn: Listener) => {
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event)!.add(fn)
  },
  off: (event: string, fn: Listener) => listeners.get(event)?.delete(fn),
}
vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => fakeClient }))

import { PendingInvitationsBanner } from "./PendingInvitations"

const invitation = (workspaceId: string) => ({
  workspaceId,
  workspaceName: workspaceId.toUpperCase(),
  role: "write",
  invitedBy: "Ada",
  invitedAt: "2026-12-14T10:00:00.000Z",
  inviteToken: `inv_${workspaceId}`,
})

const emit = (event: string) =>
  act(() => {
    for (const fn of listeners.get(event) ?? []) fn()
  })

const mount = () =>
  render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <PendingInvitationsBanner />
    </TamaguiProvider>,
  )

beforeEach(() => {
  listeners.clear()
  workspaceApi.listInvitations.mockReset()
  workspaceApi.acceptInvitation.mockReset()
  workspaceApi.declineInvitation.mockReset()
})

describe("PendingInvitationsBanner", () => {
  it("[MUW-AC-26] an invitation created while the banner is open appears on the invitations_changed signal, without a reload", async () => {
    workspaceApi.listInvitations.mockResolvedValueOnce({ invitations: [] })
    mount()
    await waitFor(() => expect(workspaceApi.listInvitations).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId("pending-invitations-banner")).toBeNull()

    workspaceApi.listInvitations.mockResolvedValueOnce({ invitations: [invitation("w1")] })
    emit("workspace.invitations_changed")

    expect(await screen.findByText("invited to W1")).not.toBeNull()
    expect(screen.getAllByTestId("invite-banner-accept")).toHaveLength(1)
  })

  it("[MUW-AC-28] a revoked invitation leaves the banner on the signal, and a reconnection reloads the list", async () => {
    workspaceApi.listInvitations.mockResolvedValueOnce({ invitations: [invitation("w1")] })
    mount()
    expect(await screen.findByText("invited to W1")).not.toBeNull()

    workspaceApi.listInvitations.mockResolvedValueOnce({ invitations: [] })
    emit("workspace.invitations_changed")
    await waitFor(() => expect(screen.queryByTestId("pending-invitations-banner")).toBeNull())

    workspaceApi.listInvitations.mockResolvedValueOnce({ invitations: [invitation("w2")] })
    emit("authenticated")
    expect(await screen.findByText("invited to W2")).not.toBeNull()
  })

  it("[MUW-AC-32] two invitations get Accept and Decline on each row; accepting one keeps the other working, and a reload mid-accept does not restore it", async () => {
    workspaceApi.listInvitations.mockResolvedValue({ invitations: [invitation("w1"), invitation("w2")] })
    let finishAccept: () => void = () => {}
    workspaceApi.acceptInvitation.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishAccept = resolve)),
    )
    mount()
    expect(await screen.findByText("invited to W2")).not.toBeNull()
    expect(screen.getAllByTestId("invite-banner-row")).toHaveLength(2)
    expect(screen.getAllByTestId("invite-banner-accept")).toHaveLength(2)
    expect(screen.getAllByTestId("invite-banner-decline")).toHaveLength(2)

    fireEvent.click(screen.getAllByTestId("invite-banner-accept")[0])
    // The server still lists W1 while the accept is in flight.
    emit("workspace.invitations_changed")
    await waitFor(() => expect(workspaceApi.listInvitations).toHaveBeenCalledTimes(2))
    await act(async () => finishAccept())

    await waitFor(() => expect(screen.queryByText("invited to W1")).toBeNull())
    expect(workspaceApi.acceptInvitation).toHaveBeenCalledWith({ inviteToken: "inv_w1" })
    expect(screen.getAllByTestId("invite-banner-row")).toHaveLength(1)

    workspaceApi.declineInvitation.mockResolvedValueOnce(undefined)
    fireEvent.click(screen.getByTestId("invite-banner-decline"))
    await waitFor(() => expect(screen.queryByTestId("pending-invitations-banner")).toBeNull())
    expect(workspaceApi.declineInvitation).toHaveBeenCalledWith({ inviteToken: "inv_w2" })
  })
})
