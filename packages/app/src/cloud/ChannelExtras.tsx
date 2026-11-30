import type React from "react"

export function useChatHeaderExtra(_channelId?: string | null): React.ReactNode {
  return null
}

const NO_META: Record<string, string> = {}

export function useConversationMeta(_channelIds: string[]): Record<string, string> {
  return NO_META
}

export function useTaskCardExtra(_taskId: string, _channelId?: string | null): React.ReactNode {
  return null
}
