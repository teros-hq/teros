import type React from "react"
import { XStack, YStack } from "tamagui"
import { T } from "../../ui/ds/Text"
import { useColors } from "./useColors"

interface EntityRowProps {
  /** Left slot (Avatar, IconTile, StatusDot, etc). */
  leading?: React.ReactNode
  /** Main line (sans 13). */
  title: string
  /** Optional secondary line, mono 11 text3. */
  subtitle?: React.ReactNode
  /** Array of chips/badges to the right of the title (e.g. role, category). */
  badges?: React.ReactNode
  /** Meta to the right of the row (timestamp, count). */
  meta?: React.ReactNode
  /** Callback on clicking the row. If passed, it adds pressStyle. */
  onPress?: () => void
  /** Trailing slot (ChevronRight to expand, etc.). */
  trailing?: React.ReactNode
}

/** A list row (`.lrow`): hairline separator, nest wash on hover when pressable. */
export function EntityRow({
  leading,
  title,
  subtitle,
  badges,
  meta,
  onPress,
  trailing,
}: EntityRowProps): React.ReactNode {
  const c = useColors()
  return (
    <XStack
      gap={10}
      paddingHorizontal={10}
      paddingVertical={8}
      alignItems="center"
      borderBottomWidth={1}
      borderBottomColor={c.border}
      cursor={onPress ? "pointer" : "default"}
      onPress={onPress}
      pressStyle={onPress ? { backgroundColor: c.nestHover } : undefined}
      hoverStyle={onPress ? { backgroundColor: c.nestHover } : undefined}
    >
      {leading}
      <YStack flex={1} minWidth={0} gap={2}>
        <XStack gap={6} alignItems="center">
          <T step="sm" numberOfLines={1} style={{ flexShrink: 1 }}>
            {title}
          </T>
          {badges}
        </XStack>
        {subtitle && (
          <T step="code" tone="text3" numberOfLines={1} style={{ fontSize: 11, lineHeight: 14 }}>
            {subtitle}
          </T>
        )}
      </YStack>
      {meta && (
        <XStack alignItems="center" gap={6} flexShrink={0}>
          {meta}
        </XStack>
      )}
      {trailing}
    </XStack>
  )
}
