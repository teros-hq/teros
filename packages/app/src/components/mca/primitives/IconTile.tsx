import type React from "react"
import { Image, XStack } from "tamagui"
import { Ph } from "../../ui/ds/Icon"
import { T } from "../../ui/ds/Text"
import { useColors } from "./useColors"

interface IconTileProps {
  /** Image URL. Takes precedence over icon/fallback. */
  src?: string
  /** React icon node (fallback when there is no src). */
  icon?: React.ReactNode
  /** Phosphor icon name, drawn in the tile's accent. Never an emoji in `label`. */
  ph?: string
  /** Short text (e.g. an initial or 2 letters) when there is no src and no icon. */
  label?: string
  /** Size in px. Default 32. */
  size?: number
  /** Accent color: paints the semi-translucent bg and the label. Default: the theme's violet. */
  accent?: string
  /** Rounded corners. Default 8 (the prototype's `.tile`: 6 on xs, 10 from 36 up). */
  radius?: number
}

/** The prototype's `.tile`: violet wash + accent glyph (or initials), no border. */
export function IconTile({
  src,
  icon,
  ph,
  label,
  size = 32,
  accent,
  radius = 8,
}: IconTileProps): React.ReactNode {
  const c = useColors()
  if (src) {
    return <Image source={{ uri: src }} width={size} height={size} borderRadius={radius} />
  }

  const color = accent ?? c.accent
  const bg = accent ? `${accent}1a` : c.tile
  const fontSize = Math.max(9, Math.round(size * 0.35))

  return (
    <XStack
      width={size}
      height={size}
      borderRadius={radius}
      backgroundColor={bg}
      alignItems="center"
      justifyContent="center"
      flexShrink={0}
      overflow="hidden"
    >
      {icon ?? (ph ? <Ph name={ph} size={Math.round(size * 0.55)} color={color} /> : null) ?? (
        <T step="code" color={color} style={{ fontSize, lineHeight: fontSize + 2 }}>
          {label?.slice(0, 2) ?? "?"}
        </T>
      )}
    </XStack>
  )
}
