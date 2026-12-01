/**
 * phIcon — a Phosphor glyph as an icon component, for code that passes icons
 * around as components (`const Icon = done ? CheckIcon : ClockIcon`, then
 * `<Icon size={9} color={…} />`). Same call shape as the Lucide components it
 * replaces, so those call sites keep working while drawing the DS icon family.
 */
import type { ComponentType } from "react"
import type { ViewStyle } from "react-native"
import { Ph } from "./Icon"

export type PhIconComponent = ComponentType<{ size?: number; color?: string; style?: ViewStyle }>

export function phIcon(name: string): PhIconComponent {
  function PhIcon({ size, color, style }: { size?: number; color?: string; style?: ViewStyle }) {
    return <Ph name={name} size={size} color={color} style={style} />
  }
  PhIcon.displayName = `phIcon(${name})`
  return PhIcon
}
