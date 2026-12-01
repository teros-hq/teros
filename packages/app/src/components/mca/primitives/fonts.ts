/**
 * Font family names — Teros Design System v0.3.0.
 *
 * Geist (interface), Goudy Bookletter (headlines, names, the agent's messages)
 * and Geist Mono (code and data). All SIL OFL 1.1, self-hosted in
 * `public/fonts/` and declared in `public/fonts/teros-fonts.css`, which both
 * `app/+html.tsx` and `public/index.html` link. React Native Web resolves
 * `fontFamily` by these literal names, so components reference the constants
 * below instead of hardcoding the strings.
 *
 * Brand rule: weight 400 everywhere — hierarchy comes from size, family and
 * colour, never from bold. Only 400 is shipped.
 */


/** Primary UI typeface — Geist (400). */
export const FONT_SANS = "Geist"

/** Editorial serif for headlines and names — Goudy Bookletter (400), with
 *  lining figures from Teros Cifras declared under the same family. */
export const FONT_SERIF = "Goudy Bookletter"

/** Monospace for ids, versions, counters — Geist Mono (400). */
export const FONT_MONO = "Geist Mono"

/** Reading serif for the agent's message prose. In DS v0.3.0 the agent's
 *  messages are set in the same Goudy Bookletter as the headlines. ONE family
 *  name, not a list: RenderHtml's CSS processor keeps only the first family it
 *  finds in `systemFonts`. Native has no brand faces and falls back. */
export const FONT_SERIF_TEXT = FONT_SERIF
