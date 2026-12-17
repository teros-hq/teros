import { type ReactNode, useState } from "react"
import { Platform, Pressable, View, type ViewStyle } from "react-native"
import { colors as semantic } from "../mca/primitives/colors"
import { useColors } from "../mca/primitives/useColors"

const web = (style: object) => (Platform.OS === "web" ? (style as ViewStyle) : null)

/** A row of the list. */
export function ListRow({
  on,
  faded,
  raised = false,
  onPress,
  leading,
  children,
  testID,
}: {
  /** Its card is the one on screen. */
  on: boolean
  /** Answered, or no longer valid. */
  faded: boolean
  /** On a surface of its own: it asks for something. */
  raised?: boolean
  onPress: () => void
  leading?: ReactNode
  children: ReactNode
  testID: string
}) {
  const c = useColors()
  const [hover, setHover] = useState(false)
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      aria-current={on}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={[
        {
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 12,
          paddingHorizontal: 12,
          paddingVertical: raised ? 14 : 10,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: raised ? (on ? semantic.purple300 : c.border) : "transparent",
          backgroundColor: raised
            ? hover && !on
              ? c.bgCardHover
              : c.bgCard
            : on
              ? c.wash2
              : hover
                ? c.wash
                : "transparent",
        },
        web({ cursor: "pointer", transition: "background 0.2s" }),
      ]}
    >
      {leading}
      <View style={{ flex: 1, minWidth: 0, gap: 2, opacity: faded ? 0.55 : 1 }}>{children}</View>
    </Pressable>
  )
}
