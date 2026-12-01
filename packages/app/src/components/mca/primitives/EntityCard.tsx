import type React from "react"
import { XStack, YStack } from "tamagui"
import { T } from "../../ui/ds/Text"
import { useColors } from "./useColors"

interface EntityCardHeaderProps {
  /** Left slot (Avatar, IconTile). */
  leading?: React.ReactNode
  /** Card title. String → default style (sans 13). ReactNode → full control. */
  title: string | React.ReactNode
  /** Subtitle. String → mono 11 text3 single-line. ReactNode → full control. */
  subtitle?: string | React.ReactNode
  /** Chips/badges aligned to the right of the header. */
  meta?: React.ReactNode
}

/**
 * Rich visual header for an entity card. Reused by EntityCard and
 * by wrappers that want only the header piece without the body.
 *
 * `title` and `subtitle` accept a string (default style) or ReactNode (when
 * the caller needs specific decorations — strikethrough, highlight,
 * inline tags). Backwards compatible: passing a string still works.
 */
export function EntityCardHeader({
  leading,
  title,
  subtitle,
  meta,
}: EntityCardHeaderProps): React.ReactNode {
  const c = useColors()
  return (
    <XStack
      gap={10}
      paddingHorizontal={12}
      paddingVertical={10}
      alignItems="center"
      borderBottomWidth={1}
      borderBottomColor={c.border}
    >
      {leading}
      <YStack flex={1} minWidth={0} gap={2}>
        {typeof title === "string" ? (
          <T step="sm" numberOfLines={1}>
            {title}
          </T>
        ) : (
          title
        )}
        {subtitle &&
          (typeof subtitle === "string" ? (
            <T step="code" tone="text3" numberOfLines={1} style={{ fontSize: 11, lineHeight: 14 }}>
              {subtitle}
            </T>
          ) : (
            subtitle
          ))}
      </YStack>
      {meta && (
        <XStack alignItems="center" gap={6} flexShrink={0}>
          {meta}
        </XStack>
      )}
    </XStack>
  )
}

interface EntityCardProps extends EntityCardHeaderProps {
  /** Card content (KeyValueGrid, section list, etc.). */
  children?: React.ReactNode
}

/**
 * Container card with a rich header (leading slot + title + subtitle + meta) and
 * an optional body. Alternative to ToolCallCard when a denser layout is wanted
 * without the expand/collapse state. Painted as a step card (radius 10,
 * hairline) inside the tool card body.
 */
export function EntityCard({
  leading,
  title,
  subtitle,
  meta,
  children,
}: EntityCardProps): React.ReactNode {
  const c = useColors()
  return (
    <YStack
      backgroundColor={c.bgStep}
      borderRadius={10}
      borderWidth={1}
      borderColor={c.border}
      overflow="hidden"
    >
      <EntityCardHeader leading={leading} title={title} subtitle={subtitle} meta={meta} />
      {children && (
        <YStack padding={12} gap={8}>
          {children}
        </YStack>
      )}
    </YStack>
  )
}
