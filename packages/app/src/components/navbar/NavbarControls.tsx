/**
 * The two controls of the navbar's size: a button that hides and shows it, on
 * the first line of the screen (at the right of the brand, or in the corner
 * before the tabs when hidden), and its edge, dragged to make it wide, a rail,
 * or hide it.
 *
 * @spec NAV-REQ-26, NAV-REQ-29
 */
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { useColors } from "../mca/primitives/useColors"
import { IconBtn } from "../ui/ds"
import { SplitHandle } from "../workspace/SplitHandle"
import { COLLAPSED_WIDTH, EXPANDED_WIDTH } from "./primitives"

const SIZE = 28
/** Centred on the 44px tab bar. */
const TOP = 8
/** Centred on the 64px rail; the corner of a hidden navbar uses the same point. */
const LEFT = 18
/** Where the tabs start when the corner holds the button. */
export const TOGGLE_END = LEFT + SIZE + 6

/** @spec NAV-REQ-26 */
export function NavbarHideButton({ hidden, waiting = false, shortcut, onPress }: {
  hidden: boolean
  /** Something waits for the person and the navbar that says so is hidden. */
  waiting?: boolean
  shortcut: string
  onPress: () => void
}) {
  const { t } = useTranslation()
  const c = useColors()
  const label = hidden ? t("nav.show") : t("nav.hide")
  return (
    <View>
      <IconBtn
        icon="sidebar-simple"
        plain
        sm
        testID="navbar-toggle"
        onPress={onPress}
        title={`${label} (${shortcut})`}
        accessibilityLabel={waiting ? `${label}. ${t("nav.waiting")}` : label}
      />
      {waiting ? (
        <View
          testID="navbar-toggle-waiting"
          style={{
            pointerEvents: "none",
            position: "absolute",
            top: 3,
            right: 3,
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: c.tint.a.tx,
          }}
        />
      ) : null}
    </View>
  )
}

/** The button of a hidden navbar, over the content's corner. */
export function NavbarCorner({ top, ...button }: { top: number; waiting: boolean; shortcut: string; onPress: () => void }) {
  return (
    <View style={{ position: "absolute", left: LEFT, top: TOP + top, zIndex: 30 }}>
      <NavbarHideButton hidden {...button} />
    </View>
  )
}

/** Dragged left of this the navbar hides; left of the middle of its two widths, it is the rail. */
const HIDE_BELOW = 32
const RAIL_BELOW = (COLLAPSED_WIDTH + EXPANDED_WIDTH) / 2

export type NavbarSize = "hidden" | "rail" | "wide"

export function sizeAt(x: number): NavbarSize {
  return x < HIDE_BELOW ? "hidden" : x < RAIL_BELOW ? "rail" : "wide"
}

/**
 * The navbar's edge (web), dragged to resize it. It stays mounted at the
 * screen's edge while the navbar is hidden: a drag that hides it goes on, and
 * resting there peeks (NAV-REQ-28).
 * @spec NAV-REQ-29
 */
export function NavbarEdge({ at, hidden, onSize, onRest, onLeave }: {
  at: number
  hidden: boolean
  onSize: (size: NavbarSize) => void
  onRest: () => void
  onLeave: () => void
}) {
  const { t } = useTranslation()
  return (
    <View
      testID="navbar-edge"
      {...({ onMouseEnter: hidden ? onRest : undefined, onMouseLeave: onLeave, title: hidden ? undefined : t("nav.resize") } as any)}
      style={{
        position: "absolute",
        left: at - (hidden ? 0 : 4),
        width: hidden ? 6 : 8,
        // Hidden, it leaves the corner to the button.
        top: hidden ? 44 : 0,
        bottom: 0,
        zIndex: 45,
        flexDirection: "row",
        justifyContent: "center",
        overflow: "hidden",
        opacity: hidden ? 0 : 1,
      }}
    >
      <SplitHandle direction="horizontal" grip onPosition={(x) => onSize(sizeAt(x))} />
    </View>
  )
}
