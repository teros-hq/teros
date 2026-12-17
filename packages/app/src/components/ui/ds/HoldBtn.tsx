/**
 * HoldBtn (native) — the same gesture as the web one, with the colour filling
 * the pill and without the blur.
 */
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Animated, AppState, Easing, Pressable, View } from "react-native"
import { colors as semantic } from "../../mca/primitives/colors"
import { useColors } from "../../mca/primitives/useColors"
import { HINT_MS, HOLD_MS, type HoldBtnProps, REST_MS, TAP_MS } from "./HoldBtn.types"
import { T } from "./Text"

/** @spec WAIT-REQ-10 */
export function HoldBtn({
  children,
  onHold,
  tone,
  size = "md",
  disabled,
  style,
  testID,
}: HoldBtnProps) {
  const c = useColors()
  const { t } = useTranslation()
  const [width, setWidth] = useState(0)
  const [hint, setHint] = useState(false)
  const [done, setDone] = useState(false)
  const filled = useRef(new Animated.Value(0)).current
  const started = useRef<number | null>(null)

  const empty = () =>
    Animated.timing(filled, { toValue: 0, duration: 300, useNativeDriver: false }).start()
  const begin = () => {
    if (done) return
    started.current = Date.now()
    setHint(false)
    Animated.timing(filled, {
      toValue: 1,
      duration: HOLD_MS,
      easing: Easing.linear,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (!finished || started.current === null) return
      started.current = null
      setDone(true)
      onHold()
    })
  }
  const stop = () => {
    if (started.current === null) return
    if (Date.now() - started.current < TAP_MS) setHint(true)
    started.current = null
    empty()
  }
  const stopRef = useRef(stop)
  stopRef.current = stop

  useEffect(() => {
    const change = AppState.addEventListener("change", (s) => s !== "active" && stopRef.current())
    return () => change.remove()
  }, [])
  useEffect(() => {
    if (!hint && !done) return
    const timer = setTimeout(
      () => {
        setHint(false)
        if (done) {
          setDone(false)
          filled.setValue(0)
        }
      },
      done ? REST_MS : HINT_MS,
    )
    return () => clearTimeout(timer)
  }, [hint, done, filled])

  const label = (color: string) => (
    <T step={size === "sm" ? "12" : "sm"} color={color} numberOfLines={1}>
      {children}
    </T>
  )
  const pad = size === "sm" ? 12 : 16
  return (
    <View style={[{ maxWidth: "100%" }, style]}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityHint={t("hold.how")}
        disabled={disabled}
        // Leaving the button ends the press, and with it the hold.
        pressRetentionOffset={10}
        onPressIn={begin}
        onPressOut={stop}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={{
          height: size === "sm" ? 28 : 36,
          paddingHorizontal: pad,
          borderRadius: 100,
          overflow: "hidden",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: c.inkPill,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        {label(c.inkPillText)}
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            overflow: "hidden",
            backgroundColor: tone === "destroy" ? semantic.red : semantic.purple300,
            width: filled.interpolate({ inputRange: [0, 1], outputRange: [0, width] }),
          }}
        >
          <View
            style={{
              width,
              flex: 1,
              paddingHorizontal: pad,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {label("#FFFFFF")}
          </View>
        </Animated.View>
      </Pressable>
      {hint ? (
        <View accessibilityLiveRegion="polite" style={{ paddingTop: 6 }}>
          <T step="sm" tone="text2">
            {t("hold.hint")}
          </T>
        </View>
      ) : null}
    </View>
  )
}
