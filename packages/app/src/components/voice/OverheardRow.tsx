/**
 * OverheardRow — transparency turned into a row (ui-evolution.md §3.4) ⭐
 *
 * REQ-9, Pablo's decision #5: everything heard-but-not-addressed (passive)
 * is kept VISIBLE in the chat, faint — "Voz · escuchado", no avatar,
 * type one notch smaller. It is the visible proof that nothing enters the
 * context in secret (UX §6.2, §10.4).
 *
 * Density (Pablo's feedback, 20:20 — "aún más tenue"): no box, no
 * border, no icon — just the sentence in italic gray and its meta below. What is
 * overheard does not compete for form with anything: it is read in passing, as it was heard.
 *
 * In `passive` it is ALL that appears, piling up in silence — zero
 * replies around it (AC-3).
 *
 * Difference from a normal voice bubble (UX §8.2): the normal one carries the meta
 * "Voz" at the same height as the text (first-class content); the
 * overheard one is a notch smaller — it was heard, but did not enter the dialogue.
 *
 * The gray is `c.text3` — the "escuchado sin respuesta" tone of the voice
 * language (the same neutral step as the `passive` moon in the orb), in light
 * and in dark.
 *
 * Gated by the voice.mode-ui feature flag (mounted only by v2 surfaces).
 */

import React from "react"
import { useTranslation } from "react-i18next"
import { Platform, View } from "react-native"
import { getDateLocale } from "../../i18n"
import { T } from "../ui/ds"

export interface OverheardRowProps {
  /** The overheard phrase, verbatim. */
  text: string
  /** When it was heard. */
  timestamp: Date | number
}

export function OverheardRow({ text, timestamp }: OverheardRowProps) {
  const { t } = useTranslation()
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp)
  const timeString = date.toLocaleTimeString(getDateLocale(), {
    hour: "2-digit",
    minute: "2-digit",
  })

  return (
    <View
      style={[
        // Pablo (PoC 2026-10-31): overheard is the USER's side of the thread —
        // right-aligned like their messages, just muted.
        { alignSelf: "flex-end", alignItems: "flex-end", maxWidth: "85%", gap: 2, opacity: 0.85 },
        Platform.OS === "web" ? ({ userSelect: "text" } as any) : null,
      ]}
    >
      <T step="sm" tone="text3" style={{ fontStyle: "italic", textAlign: "right" }}>
        {text}
      </T>
      {/* Meta — "13:26 · Voz · escuchado": one notch smaller than the normal bubble */}
      <T step="codenote" tone="text3" style={{ textTransform: "none", opacity: 0.85 }}>
        {timeString} · {t("voice.overheard.meta", { defaultValue: "Voz · escuchado" })}
      </T>
    </View>
  )
}
