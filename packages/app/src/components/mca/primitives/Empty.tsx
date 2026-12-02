import type React from "react"
import { YStack } from "tamagui"
import { T } from "../../ui/ds/Text"

interface EmptyProps {
  /** Optional icon above the message. */
  icon?: React.ReactNode
  /** Main message. */
  message: string
  /** Additional text (hint, next action). */
  hint?: string
}

/**
 * Empty state: icon + message + optional hint. Centred with generous
 * padding so it does not look like a "data missing bug".
 */
export function Empty({ icon, message, hint }: EmptyProps): React.ReactNode {
  return (
    <YStack
      paddingVertical={24}
      paddingHorizontal={12}
      alignItems="center"
      justifyContent="center"
      gap={6}
    >
      {icon}
      <T step="sm" tone="text2" center>
        {message}
      </T>
      {hint && (
        <T step="12" tone="text3" center>
          {hint}
        </T>
      )}
    </YStack>
  )
}
