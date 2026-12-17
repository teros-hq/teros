/**
 * A decision once taken (DECI-REQ-14): what was chosen, marked, in the place of
 * the controls, and under it until when it can be undone or that it no longer can.
 */
import {
  DECISION_UNDO_MS,
  type DecisionCard as Decision,
  type DecisionValue,
  picksFromList,
} from "@teros/shared"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { useAuthStore } from "../../store/authStore"
import { colors as semantic } from "../mca/primitives/colors"
import { FONT_SERIF } from "../mca/primitives/fonts"
import { useColors } from "../mca/primitives/useColors"
import { Btn, Ph, T } from "../ui/ds"
import { DecisionImage } from "./DecisionImage"

interface Choice {
  label: string
  detail?: string
  image?: string
  chosen: boolean
}

/** The options of the question, each marked or not. */
function choices(d: Decision): Choice[] {
  const { ask, answer } = d
  if (!answer) return []
  const { value } = answer
  const inWords: Choice = { label: answer.decided, chosen: true }
  if (!ask) {
    return [
      inWords,
      ...d.discarded.map((o) => ({ label: o.label, detail: o.reason, chosen: false })),
    ]
  }
  const options = optionsOf(ask, value)
  const none = !options.some((o) => o.chosen)
  return none ? [inWords, ...options] : options
}

function optionsOf(ask: NonNullable<Decision["ask"]>, value: DecisionValue | null): Choice[] {
  switch (ask.kind) {
    case "yes-no":
      return (["yes", "no"] as const).map((side) => ({
        label: ask[side].label,
        chosen: side === value,
      }))
    case "pick-one": {
      const list = picksFromList(ask)
      return ask.options.map((o) => ({
        label: o.label,
        detail: list ? o.detail : undefined,
        image: o.image,
        chosen: o.label === value,
      }))
    }
    case "pick-several":
      return ask.options.map((o) => ({
        ...o,
        chosen: Array.isArray(value) && value.includes(o.label),
      }))
    // The answer is one number or the whole list: nothing is left out.
    case "amount":
    case "order":
      return []
  }
}

function Mark({ on }: { on: boolean }) {
  const c = useColors()
  return (
    <View
      style={{
        width: 22,
        height: 22,
        borderRadius: 11,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: on ? semantic.purple300 : "transparent",
        borderWidth: on ? 0 : 1.5,
        borderColor: c.border,
      }}
    >
      {on ? <Ph name="check" size={13} weight="bold" color="#FFFFFF" /> : null}
    </View>
  )
}

function ChoiceRow({ choice, position }: { choice: Choice; position?: number }) {
  const c = useColors()
  const { chosen } = choice
  return (
    <View
      testID={chosen ? "decision-chosen" : "decision-left-out"}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: chosen ? "transparent" : c.border,
        backgroundColor: position ? c.nest : chosen ? c.tint.i.bg : "transparent",
      }}
    >
      {position ? (
        <T style={{ fontFamily: FONT_SERIF, fontSize: 22, lineHeight: 26, color: c.accent }}>
          {position}
        </T>
      ) : (
        <Mark on={chosen} />
      )}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <T step="base" tone={chosen ? "text" : "text3"}>
          {choice.label}
        </T>
        <T step="sm" tone={chosen ? "text2" : "text3"}>
          {choice.detail}
        </T>
      </View>
    </View>
  )
}

/** In the shape of the button that was pressed, which no longer is one. */
function ChoicePill({ choice }: { choice: Choice }) {
  const c = useColors()
  const { chosen } = choice
  return (
    <View
      testID={chosen ? "decision-chosen" : "decision-left-out"}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 40,
        maxWidth: "100%",
        paddingHorizontal: 18,
        paddingVertical: 8,
        borderRadius: 20,
        borderWidth: 1.5,
        borderColor: chosen ? semantic.purple300 : c.border,
        backgroundColor: chosen ? c.tint.i.bg : "transparent",
      }}
    >
      {chosen ? <Ph name="check" size={15} weight="bold" color={c.accent} /> : null}
      <T step="base" tone={chosen ? "text" : "text3"} style={{ flexShrink: 1 }}>
        {choice.label}
      </T>
    </View>
  )
}

/** What was chosen; with `full`, also what was left out. @spec DECI-REQ-14 */
export function DecisionAnswer({ d, full }: { d: Decision; full: boolean }) {
  const { ask, answer } = d
  if (!answer) return null
  if (ask?.kind === "amount" && answer.value !== null) {
    return (
      <View
        testID="decision-chosen"
        style={{ flexDirection: "row", alignItems: "center", gap: 14 }}
      >
        <Mark on />
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6, flexShrink: 1 }}>
          <T style={{ fontFamily: FONT_SERIF, fontSize: 44, lineHeight: 52 }}>
            {String(answer.value)}
          </T>
          <T step="base" tone="text2">
            {ask.unit}
          </T>
        </View>
      </View>
    )
  }
  if (ask?.kind === "order" && Array.isArray(answer.value)) {
    return (
      <View style={{ gap: 8 }}>
        {answer.value.map((label, i) => (
          <ChoiceRow
            key={label}
            position={i + 1}
            choice={{
              label,
              detail: ask.items.find((x) => x.label === label)?.detail,
              chosen: true,
            }}
          />
        ))}
      </View>
    )
  }
  const shown = choices(d).filter((o) => full || o.chosen)
  if (shown.some((o) => o.image)) {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: 12 }}>
        {shown.map((o) => (
          <View key={o.label} style={{ maxWidth: 160, alignItems: "center", gap: 12 }}>
            {o.image ? (
              <View style={{ opacity: o.chosen ? 1 : 0.45 }}>
                <DecisionImage
                  image={o.image}
                  workspaceId={d.workspaceId}
                  label={o.label}
                  style={{ width: 140, height: 140 }}
                />
              </View>
            ) : null}
            <ChoicePill choice={o} />
          </View>
        ))}
      </View>
    )
  }
  const pills = shown.filter((o) => !o.detail)
  const rows = shown.filter((o) => o.detail)
  return (
    <View style={{ gap: 10 }}>
      {pills.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          {pills.map((o) => (
            <ChoicePill key={o.label} choice={o} />
          ))}
        </View>
      ) : null}
      {rows.length ? (
        <View style={{ gap: 8 }}>
          {rows.map((o) => (
            <ChoiceRow key={o.label} choice={o} />
          ))}
        </View>
      ) : null}
    </View>
  )
}

const DAY_MS = 86_400_000
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)

/** "today at 22:31", "tomorrow at 9:00", "2 December at 11:40". */
function useMoment() {
  const { t, i18n } = useTranslation()
  return (ms: number): string => {
    const date = new Date(ms)
    const days = Math.round((midnight(ms) - midnight(Date.now())) / DAY_MS)
    const sameYear = date.getFullYear() === new Date().getFullYear()
    const day =
      Math.abs(days) <= 1
        ? new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" }).format(days, "day")
        : new Intl.DateTimeFormat(i18n.language, {
            day: "numeric",
            month: "long",
            year: sameYear ? undefined : "numeric",
          }).format(ms)
    const time = new Intl.DateTimeFormat(i18n.language, {
      hour: "numeric",
      minute: "2-digit",
    }).format(ms)
    // The hour is the count: "a la 1:05", "a las 2:05".
    return t("decisions.moment", { count: date.getHours(), day, time })
  }
}

/** The seconds left to undo. The server closes the time, so it never reaches zero here. */
function useSecondsLeft(until: number, running: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  const seconds = Math.ceil((until - now) / 1000)
  return Math.min(DECISION_UNDO_MS / 1000, Math.max(1, seconds))
}

/** What happens now, or who decided, and whether it can still be undone. @spec DECI-REQ-14 */
export function DecisionFoot({
  d,
  answer,
  full,
  onUndo,
  onShowNew,
}: {
  d: Decision
  answer: NonNullable<Decision["answer"]>
  full: boolean
  onUndo: () => void
  onShowNew: () => void
}) {
  const { t } = useTranslation()
  const c = useColors()
  const moment = useMoment()
  const me = useAuthStore((s) => s.user?.userId)
  const open = d.status === "proposed"
  const canUndo = open && d.canAnswer
  const later = answer.settlesAt - answer.at > DECISION_UNDO_MS
  const seconds = useSecondsLeft(answer.settlesAt, canUndo && !later)
  const by = answer.by.id === me ? t("decisions.you") : answer.by.name

  const status = () => {
    if (canUndo) {
      return (
        <T step="sm" tone="text2" testID="decision-undo-time" accessibilityLiveRegion="none">
          {later
            ? t("decisions.undoUntil", { when: moment(answer.settlesAt) })
            : t("decisions.undoFor", { count: seconds })}
        </T>
      )
    }
    if (d.status === "replaced") {
      return (
        <T step="sm" tone="text2">
          {t("decisions.replaced")}
        </T>
      )
    }
    // What an agent decided by itself was never the person's to undo.
    if (open || !d.ask) return null
    return (
      <View testID="decision-locked" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Ph name="lock-simple" size={14} color={c.text2} />
        <T step="sm" tone="text2">
          {t("decisions.locked")}
        </T>
      </View>
    )
  }
  return (
    <View
      testID="decision-result"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 12,
        borderTopWidth: 1,
        borderTopColor: c.border,
        paddingTop: 14,
      }}
    >
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 210, gap: 2 }}>
        {open || full ? <T step="base">{answer.result}</T> : null}
        {canUndo ? null : (
          <T step="base" tone={open || full ? "text2" : "text"}>
            {`${by}, ${moment(answer.at)}`}
          </T>
        )}
        {status()}
      </View>
      {canUndo ? (
        <Btn variant="sec" testID="decision-undo" onPress={onUndo}>
          {t("decisions.undo")}
        </Btn>
      ) : null}
      {d.status === "replaced" && d.replacedBy ? (
        <Btn variant="ghost" testID="decision-show-new" onPress={onShowNew}>
          {t("decisions.showNew")}
        </Btn>
      ) : null}
    </View>
  )
}
