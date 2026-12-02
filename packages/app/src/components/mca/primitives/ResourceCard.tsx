import type React from "react"
import { YStack } from "tamagui"
import { ActionBadge, type ActionVerb } from "./ActionBadge"
import { EntityCardHeader } from "./EntityCard"
import { useColors } from "./useColors"

interface ResourceCardProps {
  /** Left slot (Avatar, IconTile). */
  leading?: React.ReactNode
  /** Visible title. String → default style; ReactNode → full control (strikethrough, highlights, etc.). */
  title: string | React.ReactNode
  /** Optional subtitle. Same semantics as title. */
  subtitle?: string | React.ReactNode
  /**
   * Action verb. If set, an ActionBadge is painted to the right of the
   * header. If omitted, the card works as a detail-view (get-*).
   */
  verb?: ActionVerb
  /** Extra metadata slot to the right of the header (chips, badges). */
  meta?: React.ReactNode
  /** Card content (KeyValueGrid, PillList, text). */
  children?: React.ReactNode
}

/**
 * Resource card: header with leading + title + subtitle + optional
 * `ActionBadge` + meta, compact body with the content. Meant for:
 *
 *  - Showing the result of a `create-*` / `update-*` with the resulting
 *    resource + green/amber badge.
 *  - Showing a `get-*` as a detail-view (no `verb`, no badge).
 *  - Showing a `delete-*` / `archive-*` with the affected resource + red/gray
 *    badge (optional leading in compact).
 *
 * It relies on `EntityCardHeader` (base primitive) to keep visual
 * consistency with the rest of the MCA card ecosystem.
 */
export function ResourceCard({
  leading,
  title,
  subtitle,
  verb,
  meta,
  children,
}: ResourceCardProps): React.ReactNode {
  const c = useColors()
  const headerMeta =
    verb || meta ? (
      <>
        {verb && <ActionBadge verb={verb} />}
        {meta}
      </>
    ) : undefined

  return (
    <YStack
      backgroundColor={c.bgStep}
      borderRadius={10}
      borderWidth={1}
      borderColor={c.border}
      overflow="hidden"
    >
      <EntityCardHeader leading={leading} title={title} subtitle={subtitle} meta={headerMeta} />
      {children && (
        <YStack padding={12} gap={8}>
          {children}
        </YStack>
      )}
    </YStack>
  )
}
