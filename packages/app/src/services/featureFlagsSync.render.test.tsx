/**
 * The flags load once the session starts, whatever started it. On a fresh
 * browser the session starts on the sign-in screen (form or dev auto-login);
 * the flags used to be loaded only on the restored-session path, so every flag
 * stayed at its default until a reload.
 *
 * Renders nothing: the resolved flags in the store are the observable, over
 * the real flags store and a stand-in transport.
 */
import { act } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useFeatureFlagsStore } from "../store/featureFlagsStore"
import { subscribeFeatureFlags } from "./featureFlagsSync"

/** A transport stand-in: listeners by event, `emit` delivers a frame. */
function fakeClient(flags: Record<string, unknown>) {
  const handlers = new Map<string, Set<(data: any) => void>>()
  return {
    on: (event: string, h: (data: any) => void) => {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event)!.add(h)
    },
    off: (event: string, h: (data: any) => void) => handlers.get(event)?.delete(h),
    emit: (event: string, data?: unknown) => handlers.get(event)?.forEach((h) => h(data)),
    featureFlags: { getAll: vi.fn(async () => ({ flags: flags as Record<string, any> })) },
  }
}

const FLAGS_ON = { automate_v1: { value: true, source: "user_override", type: "boolean" } }

describe("feature flags sync", () => {
  beforeEach(() => useFeatureFlagsStore.getState().resetSession())
  afterEach(() => useFeatureFlagsStore.getState().resetSession())

  it("a session started on the sign-in screen loads the flags without a reload", async () => {
    const client = fakeClient(FLAGS_ON)
    const unsubscribe = subscribeFeatureFlags(client)
    // Before any session the flag is at its default (off).
    expect(useFeatureFlagsStore.getState().flags.automate_v1).toBeUndefined()

    // The sign-in (dev auto-login here) ends in the transport's auth_success.
    await act(async () => {
      client.emit("authenticated", { userId: "user_dev" })
    })

    expect(client.featureFlags.getAll).toHaveBeenCalledTimes(1)
    expect(useFeatureFlagsStore.getState().flags.automate_v1).toEqual({ value: true, source: "user_override", type: "boolean" })
    unsubscribe()
  })

  it("a featureFlags.changed push updates the store, and unsubscribing stops both", async () => {
    const client = fakeClient(FLAGS_ON)
    const unsubscribe = subscribeFeatureFlags(client)
    await act(async () => {
      client.emit("authenticated")
    })
    expect(useFeatureFlagsStore.getState().flags.automate_v1?.value).toBe(true)

    act(() => client.emit("featureFlags.changed", { changes: [{ flagKey: "automate_v1", value: false, source: "user_override" }] }))
    expect(useFeatureFlagsStore.getState().flags.automate_v1?.value).toBe(false)

    unsubscribe()
    await act(async () => {
      client.emit("authenticated")
    })
    expect(client.featureFlags.getAll).toHaveBeenCalledTimes(1)
  })
})
