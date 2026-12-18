import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  const heard = new Map<string, () => void>()
  return {
    heard,
    client: {
      appRequest: { ofTask: vi.fn(async () => ({ requestIds: ["req_1"] })) },
      on: (name: string, fn: () => void) => void heard.set(name, fn),
      off: (name: string) => void heard.delete(name),
    },
  }
})
vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))

import { useTaskAppRequests } from "./useAppRequest"

it("[PREQ-AC-6] a blocked task has the cards it waits for, until they are answered", async () => {
  const { result, rerender } = renderHook(
    ({ blocked }) => useTaskAppRequests("ws_1", "node_1", blocked),
    { initialProps: { blocked: false } },
  )
  expect(h.client.appRequest.ofTask).not.toHaveBeenCalled()
  rerender({ blocked: true })
  await waitFor(() => expect(result.current).toEqual(["req_1"]))
  h.client.appRequest.ofTask.mockResolvedValue({ requestIds: [] })
  await act(async () => h.heard.get("app-request.changed")?.())
  expect(result.current).toEqual([])
})
