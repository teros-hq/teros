/**
 * Feature flags sync — loads the resolved flags on every authentication and
 * applies the `featureFlags.changed` pushes.
 *
 * Subscribed once when the app mounts, for every way into a session: a
 * restored session, the sign-in forms and dev auto-login alike. It used to be
 * wired only on the restored-session path, so a session started on the
 * sign-in screen (a fresh browser) never ran `featureFlags.getAll` and every
 * flag stayed at its default — `navbar_v2` among them — until a reload.
 *
 * @spec docs/specs/core/feature-flags.md REQ-4
 */
import { useFeatureFlagsStore } from "../store/featureFlagsStore"

type FlagsClient = {
  on: (event: string, handler: (data: any) => void) => void
  off: (event: string, handler: (data: any) => void) => void
  featureFlags: { getAll: () => Promise<{ flags: Record<string, any> }> }
}

/**
 * Subscribe the flags store to the client. Returns the unsubscribe.
 * @spec docs/specs/core/feature-flags.md REQ-4
 */
export function subscribeFeatureFlags(client: FlagsClient): () => void {
  // Fetch all resolved flags for the AUTHENTICATED context: the transport
  // emits `authenticated` on every auth_success (token restore, cookie,
  // credentials and dev auto-login), so this is the one place to load them.
  const onAuthenticated = async () => {
    try {
      useFeatureFlagsStore.getState().setLoading(true)
      const flags = await client.featureFlags.getAll()
      useFeatureFlagsStore.getState().setFlags(flags.flags)
      console.log("🏳️ Feature flags loaded:", Object.keys(flags.flags ?? {}).length)
    } catch (err) {
      console.warn("[FeatureFlags] Failed to load feature flags:", err)
      useFeatureFlagsStore.getState().setError("Failed to load feature flags")
    }
  }
  const onChanged = (data: any) => {
    const changes = data?.changes as Array<{ flagKey: string; value: unknown; source: string }> | undefined
    if (changes && changes.length > 0) {
      useFeatureFlagsStore.getState().updateFlags(changes)
      console.log("🏳️ Feature flags updated:", changes.map((c) => c.flagKey).join(", "))
    }
  }
  client.on("authenticated", onAuthenticated)
  client.on("featureFlags.changed", onChanged)
  return () => {
    client.off("authenticated", onAuthenticated)
    client.off("featureFlags.changed", onChanged)
  }
}
