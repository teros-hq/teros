/**
 * The message a conversation must show when it opens: whoever links to one
 * leaves it here and opens the chat as usual. It is not a prop of the window,
 * because the window of a conversation is found again by its props.
 */
import { create } from "zustand"
import { storeRegistry } from "./session/StoreRegistry"

interface MessageTargets {
  targets: Record<string, string>
  aim: (channelId: string, messageId: string) => void
  reached: (channelId: string) => void
}

/** @spec DECI-REQ-12 */
export const useMessageTargetStore = create<MessageTargets>((set) => ({
  targets: {},
  aim: (channelId, messageId) =>
    set((s) => ({ targets: { ...s.targets, [channelId]: messageId } })),
  reached: (channelId) =>
    set((s) => {
      const { [channelId]: _, ...targets } = s.targets
      return { targets }
    }),
}))

storeRegistry.register("messageTarget", {
  resetSession: () => useMessageTargetStore.setState({ targets: {} }),
})
