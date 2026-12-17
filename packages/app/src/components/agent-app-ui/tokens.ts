/**
 * Theme tokens Teros sends to an Agent App UI (agentapps IFACE-REQ-8), taken
 * from the Teros surface palette and the Teros Design System v0.3.0 type
 * scale, so the app's kit components look like Teros. Kit 1.1 (IFACE 2.3.0)
 * also reads the extended roles, the extra type steps, the scheme and the
 * font faces sent here.
 *
 * @spec AAUI-REQ-5
 */

import type { BridgeHostOptions } from "@agentapps/ui-runtime-web"
import { colors, type SurfaceTokens } from "../mca/primitives/colors"

export type UiThemeTokens = ReturnType<BridgeHostOptions["getTokens"]>
type FontFace = NonNullable<UiThemeTokens["fontFaces"]>[number]

/** The families the surface names; the faces come over the bridge as data: URIs. */
const SANS = "Geist, system-ui, -apple-system, 'Segoe UI', sans-serif"
const SERIF = "'Goudy Bookletter', Georgia, serif"
const MONO = "'Geist Mono', ui-monospace, Menlo, monospace"

export function terosUiTokens(
  c: SurfaceTokens,
  scheme: "light" | "dark" = "light",
  fontFaces: FontFace[] = [],
): UiThemeTokens {
  return {
    version: 1,
    scheme,
    ...(fontFaces.length ? { fontFaces } : {}),
    colors: {
      background: c.bgSheet,
      surface: c.bgCard,
      surfaceAlt: c.nest,
      text: c.text,
      textMuted: c.text3,
      primary: c.accent,
      onPrimary: c.inkPillText,
      danger: colors.red,
      warning: colors.amber,
      success: colors.green,
      border: c.borderStrong,
      focus: c.borderAccentStrong,
      // Kit 1.1 roles.
      textSecondary: c.text2,
      accent: c.accent,
      surfaceNested: c.nest,
      wash: c.wash,
      selected: c.navActive,
      info: c.tint.i.tx,
      warningText: c.tint.a.tx,
      dangerText: c.tint.r.tx,
    },
    space: { none: 0, xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32, xxxl: 48 },
    radius: { none: 0, s: 4, m: 8, l: 16, xl: 24, full: 999 },
    typography: {
      caption: { fontFamily: SANS, fontSize: 12, fontWeight: "400", lineHeight: 16 },
      body: { fontFamily: SANS, fontSize: 13, fontWeight: "400", lineHeight: 18 },
      bodyStrong: { fontFamily: SANS, fontSize: 16, fontWeight: "400", lineHeight: 22 },
      title: { fontFamily: SERIF, fontSize: 22, fontWeight: "400", lineHeight: 25 },
      headline: { fontFamily: SERIF, fontSize: 36, fontWeight: "400", lineHeight: 40 },
      display: { fontFamily: SERIF, fontSize: 34, fontWeight: "400", lineHeight: 37 },
      lead: { fontFamily: SANS, fontSize: 16, fontWeight: "400", lineHeight: 22 },
      subtitle: { fontFamily: SERIF, fontSize: 18, fontWeight: "400", lineHeight: 25 },
      label: {
        fontFamily: SANS,
        fontSize: 10,
        fontWeight: "400",
        lineHeight: 12,
        letterSpacing: 1.8,
        textTransform: "uppercase",
      },
      code: { fontFamily: MONO, fontSize: 12, fontWeight: "400", lineHeight: 16 },
    },
    elevation: { none: "none", low: c.liftSm, high: c.lift },
  }
}

/**
 * The Teros fonts as the surface receives them. The frame has an opaque
 * origin, so it cannot load `/fonts/…` itself: the bytes travel as data: URIs
 * (its CSP allows `font-src data:`). Latin only; Teros Cifras gives Goudy its
 * lining figures. All SIL OFL 1.1.
 */
const FONT_FILES: { family: string; file: string; unicodeRange?: string; sizeAdjust?: number }[] = [
  { family: "Geist", file: "Geist-Regular-latin.woff2" },
  { family: "Geist Mono", file: "GeistMono-Regular-latin.woff2" },
  { family: "Goudy Bookletter", file: "GoudyBookletter1911-Regular.woff2" },
  { family: "Goudy Bookletter", file: "TerosCifras-Regular.woff2", unicodeRange: "U+0030-0039", sizeAdjust: 96 },
]

let fontFacesOnce: Promise<FontFace[]> | null = null

async function toDataUri(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return `data:font/woff2;base64,${btoa(binary)}`
}

/** Reads the fonts once per page; a font that fails is left out, never fatal. */
export function loadTerosFontFaces(base = "/fonts/"): Promise<FontFace[]> {
  fontFacesOnce ??= Promise.all(
    FONT_FILES.map(async (f) => {
      try {
        const res = await fetch(base + f.file)
        if (!res.ok) return null
        const face: FontFace = { family: f.family, url: await toDataUri(await res.blob()) }
        if (f.unicodeRange) face.unicodeRange = f.unicodeRange
        if (f.sizeAdjust) face.sizeAdjust = f.sizeAdjust
        return face
      } catch {
        return null
      }
    }),
  ).then((faces) => faces.filter((f): f is FontFace => f !== null))
  return fontFacesOnce
}
