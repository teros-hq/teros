import type React from "react"
import { XStack } from "tamagui"
import { T } from "../../ui/ds/Text"
import { useColors } from "./useColors"

interface PillListProps {
  /** Simple items as text, or React nodes (Badge, IconChip) already rendered. */
  items: Array<string | React.ReactElement>
  /** Maximum to show; the rest is summarized as "+N more". */
  max?: number
  /** Accent for the pills auto-rendered from a string. */
  accent?: string
}

/**
 * Horizontal list of compact pills (the prototype's neutral `.badge`: wash
 * background, 10px, radius 5). Useful for tags, members, labels, roles,
 * categories — any flat list that should be browsable at a single
 * glance.
 *
 * Strings become a simple pill; React elements (Badge, IconChip) are
 * inserted as-is to allow colors/icons per item.
 */
export function PillList({ items, max = 8, accent }: PillListProps): React.ReactNode {
  const c = useColors()
  const visible = items.slice(0, max)
  const overflow = items.length - visible.length
  const bg = accent ? `${accent}1a` : c.wash
  const fg = accent ?? c.text2

  return (
    <XStack flexWrap="wrap" gap={5} alignItems="center">
      {visible.map((item, i) => {
        if (typeof item === "string") {
          return (
            <XStack
              // biome-ignore lint/suspicious/noArrayIndexKey: stable, no reorder
              key={`${i}-${item}`}
              backgroundColor={bg}
              borderRadius={5}
              paddingHorizontal={7}
              paddingVertical={2}
            >
              <T step="sm" color={fg} numberOfLines={1} style={{ fontSize: 10, lineHeight: 13 }}>
                {item}
              </T>
            </XStack>
          )
        }
      // React element — clone with key
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: stable, no reorder
          <XStack key={i}>{item}</XStack>
        )
      })}
      {overflow > 0 && (
        <T step="codenote" tone="text3">
          +{overflow} more
        </T>
      )}
    </XStack>
  )
}
