import type { ViewStyle } from "react-native"

export interface SelectOption {
  value: string
  label: string
  /** Options with the same group go together, under its name. */
  group?: string
}

export interface SelectProps {
  /** What is chosen here, for who does not see it. */
  label: string
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  style?: ViewStyle
  testID?: string
}

/** The options in their groups, in the order they come. */
export function grouped(options: SelectOption[]): [group: string | undefined, SelectOption[]][] {
  const groups = new Map<string | undefined, SelectOption[]>()
  for (const o of options) groups.set(o.group, [...(groups.get(o.group) ?? []), o])
  return [...groups]
}
