import { fireEvent, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderWithTamagui as render } from "../test/renderWithTamagui"
import { useWorkspaceStore } from "../store/workspaceStore"

const { listAgents, client } = vi.hoisted(() => {
  const listAgents = vi.fn()
  return { listAgents, client: { agent: { listAgents } } }
})
vi.mock("../services/terosClientSingleton", () => ({
  getTerosClient: () => client,
}))

import { NewConversationModal } from "./NewConversationModal"

beforeEach(() => {
  listAgents.mockReset()
  useWorkspaceStore.setState({ activeWorkspaceId: null } as never)
})

describe("NewConversationModal", () => {
  it("[CHATWS-AC-1] a failed agent list shows retry and not an empty list", async () => {
    useWorkspaceStore.setState({ activeWorkspaceId: "ws_1" } as never)
    listAgents.mockRejectedValue(new Error("down"))
    render(<NewConversationModal visible onClose={() => {}} onSelectAgent={() => {}} />)

    await waitFor(() => expect(screen.getByText(/Retry|common\.retry/)).toBeTruthy())
    expect(screen.queryByText(/No agents available|conversation\.noAgentsAvailable/)).toBeNull()
    expect(listAgents).toHaveBeenCalledTimes(1)
    expect(listAgents).toHaveBeenCalledWith("ws_1")

    fireEvent.click(screen.getByText(/Retry|common\.retry/))
    await waitFor(() => expect(listAgents).toHaveBeenCalledTimes(2))
  })

  it("[CHATWS-AC-2] without a workspace the picker does not call the backend", async () => {
    render(<NewConversationModal visible onClose={() => {}} onSelectAgent={() => {}} />)

    await waitFor(() =>
      expect(screen.getByText(/Select a workspace|conversation\.selectWorkspace/)).toBeTruthy(),
    )
    expect(listAgents).not.toHaveBeenCalled()
    expect(screen.queryByText(/No agents available|conversation\.noAgentsAvailable/)).toBeNull()
  })
})
