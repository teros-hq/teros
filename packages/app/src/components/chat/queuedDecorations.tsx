import type React from "react"
import { Platform, View } from "react-native"
import { useColors } from "../mca/primitives/useColors"
import { colors as semanticColors, surface } from "../mca/primitives/colors"
import { useTranslation } from "react-i18next"
import { Ph, T } from "../ui/ds"
import { installShimmerKeyframes } from "./shimmerKeyframes"

installShimmerKeyframes()

/**
 * Overlay with linear-gradient + translateX that creates the shimmer skeleton.
 * Meant to go as the first child of a container with `position: relative`
 * and `overflow: hidden`. Web only; native falls back to a faint static overlay
 * (the wave color at 15% alpha).
 *
 * The gradient and native fallback colors adapt to the active theme
 * using `useColors()` and the DS ramps (v0.2.6) — no invented hex values.
 * Bug 2026-10-05: in light the accent wave used Purple/100, practically
 * the same color as the bubble tint (≈1:1) — it animated but was
 * invisible. Purple/200 fixed it but Pablo found it too
 * aggressive (2026-10-06) — the accent wave is now a WHITE translucent
 * sheen (45% alpha) in BOTH themes: visible but soft, and the
 * white never fights the legibility of the text under the band.
 */
export function QueuedShimmer({
  tone = "neutral",
}: {
  /**
   * 'neutral' (default): the theme's strong-border gray in dark (Main/600),
   * one step deeper in light (Main/500) — for neutral surfaces (media
   * bubbles, cross-channel messages).
   * 'accent': a violet one step lighter than the own bubble's fill
   * (Purple/200 over Purple/300 in BOTH themes) — for queued bubbles that
   * still ride the violet fill, so the wave reads as a violet sheen.
   * 'mint': the OS prototype's `.msg.user.queued` wave — Mint/100 → Main/300
   * → Mint/100 over the mint glow of the user bubble.
   */
  tone?: "neutral" | "accent" | "mint"
}): React.ReactElement {
  const c = useColors()
  const isDark = c.bgPage === surface.dark.bgPage

  // Wave color (DS v0.2.6 ramps, contrast measured on the surfaces it rides):
  // - accent: a translucent sheen (Pablo, 2026-10-06 — three passes). Light
  //   keeps the white 45% wash he validated; dark takes a whisper of PALE
  //   LAVENDER — Purple/100 at 12%.
  // - neutral: the theme's strong-border gray in dark (Main/600, 3.29:1 on
  //   bgInner); one step deeper in light (Main/500, 2.84:1).
  // - mint: Main/300 (light) / the mint tint border (dark) riding the glow.
  const ACCENT_SHEEN = isDark
    ? "rgba(231, 220, 255, 0.12)" // Purple/100 #E7DCFF at 12% — Pablo picked D4 from the intensity widget
    : "rgba(255, 255, 255, 0.45)"
  const shimmerColor =
    tone === "accent"
      ? ACCENT_SHEEN
      : tone === "mint"
        ? isDark
          ? c.tint.m.bd
          : semanticColors.main300
        : isDark
          ? c.borderStrong
          : semanticColors.main500

  const webStyle =
    Platform.OS === "web"
      ? ({
          background: `linear-gradient(90deg, transparent 0%, ${shimmerColor} 50%, transparent 100%)`,
          animation: "message-queue-shimmer 1.8s linear infinite",
          opacity: tone === "mint" ? 0.8 : 1,
        } as object)
      : // Native: no keyframes path — a faint static wash of the same wave
        // color (15% alpha) so the queued state still tints the bubble in
        // both themes.
        {
          backgroundColor:
            tone === "accent"
              ? isDark
                ? "rgba(231, 220, 255, 0.12)"
                : "rgba(255, 255, 255, 0.15)"
              : `${shimmerColor}26`,
        }

  return (
    <View
      testID="queued-shimmer"
      style={{
        pointerEvents: "none",
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        ...webStyle,
      }}
    />
  )
}

/** "Queued" mark — codenote in the accent with a clock glyph (`.msg.user.queued .time`). */
export function QueuedIndicator({ color }: { color?: string }): React.ReactElement {
  const { t } = useTranslation()
  const c = useColors()

  // The theme's accent SURFACE role (R10): Purple/200 in dark, Purple/300
  // in light — 4.83:1 on the light bubble tint and 5.65:1 on light sheets.
  const effectiveColor = color ?? c.accent

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Ph name="clock" size={11} color={effectiveColor} />
      <T step="codenote" color={effectiveColor}>
        {t("chat.queued")}
      </T>
    </View>
  )
}
