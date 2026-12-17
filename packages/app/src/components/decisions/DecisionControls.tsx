/**
 * The controls of a decision card: one set per kind of answer (DECI-REQ-11).
 * The recommended answer is violet, one that destroys or goes outside is held,
 * and the words of every button come from the agent and say what will happen.
 */
import {
  amountMeans,
  confirmLabel,
  type DecisionAsk,
  type DecisionValue,
  picksFromList,
} from "@teros/shared"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Platform, Pressable, TextInput, View, type ViewStyle } from "react-native"
import { colors as semantic } from "../mca/primitives/colors"
import { FONT_SERIF } from "../mca/primitives/fonts"
import { useColors } from "../mca/primitives/useColors"
import { Btn, HoldBtn, holdLabel, Ph, T } from "../ui/ds"
import { DecisionImage } from "./DecisionImage"

type Ask<K extends DecisionAsk["kind"]> = Extract<DecisionAsk, { kind: K }>

interface ControlProps<K extends DecisionAsk["kind"]> {
  ask: Ask<K>
  question: string
  workspaceId: string
  onAnswer: (value: DecisionValue) => void
  /** "Something else", at the end of the controls. */
  other: ReactNode
}

const web = (style: object) => (Platform.OS === "web" ? (style as ViewStyle) : null)

/** The row of buttons under the paragraph or the options. */
export function AnswerRow({ children, tight }: { children: ReactNode; tight?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 10,
        marginLeft: tight ? -12 : 0,
      }}
    >
      {children}
    </View>
  )
}

/**
 * A button that answers. What destroys or goes outside the company is held,
 * never clicked. @spec WAIT-REQ-11
 */
function AnswerBtn({
  held,
  label,
  recommended = true,
  disabled,
  onPress,
  testID,
}: {
  held?: { destroys?: boolean; outside?: boolean }
  label: string
  recommended?: boolean
  disabled?: boolean
  onPress: () => void
  testID: string
}) {
  const { t } = useTranslation()
  if (!disabled && (held?.destroys || held?.outside)) {
    return (
      <HoldBtn testID={testID} tone={held.destroys ? "destroy" : "send"} onHold={onPress}>
        {holdLabel(t, label)}
      </HoldBtn>
    )
  }
  return (
    <Btn
      testID={testID}
      variant={recommended ? "primary" : "sec"}
      disabled={disabled}
      onPress={onPress}
    >
      {label}
    </Btn>
  )
}

/** An option of a list: pressing it only marks it, so it never looks like a button. */
function MarkRow({
  role,
  option,
  checked,
  onPress,
  children,
}: {
  role: "radio" | "checkbox"
  option: { label: string; detail: string }
  checked: boolean
  onPress: () => void
  /** The mark: a circle or a box. */
  children: ReactNode
}) {
  const c = useColors()
  const [hover, setHover] = useState(false)
  return (
    <Pressable
      testID="decision-option"
      accessibilityRole={role}
      accessibilityState={{ checked }}
      aria-checked={checked}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderRadius: 14,
          backgroundColor: checked ? c.tint.i.bg : hover ? c.nestHover : c.nest,
        },
        web({ transition: "background 0.2s", cursor: "pointer" }),
      ]}
    >
      {children}
      <TwoLines label={option.label} detail={option.detail} />
    </Pressable>
  )
}

function TwoLines({ label, detail }: { label: string; detail: string }) {
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <T step="base">{label}</T>
      <T step="sm" tone="text2">
        {detail}
      </T>
    </View>
  )
}

function YesNo({ ask, onAnswer, other }: ControlProps<"yes-no">) {
  return (
    <AnswerRow>
      {(["yes", "no"] as const).map((side) => (
        <AnswerBtn
          key={side}
          testID={`decision-${side}`}
          held={ask[side]}
          recommended={ask.recommended === side}
          label={ask[side].label}
          onPress={() => onAnswer(side)}
        />
      ))}
      {other}
    </AnswerRow>
  )
}

type Option = Ask<"pick-one">["options"][number]

/** Two options, or pictures: each has its button, and pressing it decides. */
function PickButton({
  ask,
  option,
  onAnswer,
}: {
  ask: Ask<"pick-one">
  option: Option
  onAnswer: (v: string) => void
}) {
  return (
    <AnswerBtn
      testID="decision-option"
      held={option}
      recommended={option.label === ask.recommended}
      label={option.label}
      onPress={() => onAnswer(option.label)}
    />
  )
}

function PickPicture({ ask, workspaceId, onAnswer, other }: ControlProps<"pick-one">) {
  return (
    <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {ask.options.map((o) => (
          <View key={o.label} style={{ flex: 1, minWidth: 96, alignItems: "center", gap: 12 }}>
            <DecisionImage
              image={o.image as string}
              workspaceId={workspaceId}
              label={`${o.label}. ${o.detail}`}
              style={{ width: "100%", maxWidth: 160, aspectRatio: 1 }}
            />
            <PickButton ask={ask} option={o} onAnswer={onAnswer} />
          </View>
        ))}
      </View>
      <AnswerRow tight>{other}</AnswerRow>
    </>
  )
}

/** Three or four: pressing one only marks it, and the button says what will be done. */
function PickFromList({ ask, question, onAnswer, other }: ControlProps<"pick-one">) {
  const c = useColors()
  const { t } = useTranslation()
  const [on, setOn] = useState(ask.recommended)
  const label = confirmLabel(ask, on)
  return (
    <>
      <View accessibilityRole="radiogroup" accessibilityLabel={question} style={{ gap: 8 }}>
        {ask.options.map((o) => (
          <MarkRow
            key={o.label}
            role="radio"
            option={o}
            checked={o.label === on}
            onPress={() => setOn(o.label)}
          >
            <View
              style={{
                width: 22,
                height: 22,
                borderRadius: 11,
                borderWidth: o.label === on ? 7 : 1.5,
                borderColor: o.label === on ? semantic.purple300 : c.text3,
                backgroundColor: o.label === on ? "#FFFFFF" : "transparent",
              }}
            />
          </MarkRow>
        ))}
      </View>
      <AnswerRow>
        <AnswerBtn
          testID="decision-confirm"
          held={ask.options.find((o) => o.label === on)}
          disabled={label === null}
          label={label ?? t("decisions.chooseOne")}
          onPress={() => onAnswer(on)}
        />
        {other}
      </AnswerRow>
    </>
  )
}

function PickOne(props: ControlProps<"pick-one">) {
  const { ask, onAnswer, other } = props
  if (ask.options[0].image) return <PickPicture {...props} />
  if (picksFromList(ask)) return <PickFromList {...props} />
  return (
    <AnswerRow>
      {ask.options.map((o) => (
        <PickButton key={o.label} ask={ask} option={o} onAnswer={onAnswer} />
      ))}
      {other}
    </AnswerRow>
  )
}

function PickSeveral({ ask, question, onAnswer, other }: ControlProps<"pick-several">) {
  const c = useColors()
  const { t } = useTranslation()
  const [on, setOn] = useState<string[]>(ask.recommended)
  const label = confirmLabel(ask, on)
  const over = on.length - (ask.max ?? ask.options.length)
  return (
    <>
      <View accessibilityLabel={question} style={{ gap: 8 }}>
        {ask.options.map((o) => {
          const checked = on.includes(o.label)
          return (
            <MarkRow
              key={o.label}
              role="checkbox"
              option={o}
              checked={checked}
              onPress={() =>
                // Always in the order of the question, whatever the order of the presses.
                setOn(
                  ask.options
                    .map((x) => x.label)
                    .filter((x) => (x === o.label ? !checked : on.includes(x))),
                )
              }
            >
              <View
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 7,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: checked ? semantic.purple300 : "transparent",
                  borderWidth: checked ? 0 : 1.5,
                  borderColor: c.text3,
                }}
              >
                {checked ? <Ph name="check" size={13} weight="bold" color="#FFFFFF" /> : null}
              </View>
            </MarkRow>
          )
        })}
      </View>
      <AnswerRow>
        <AnswerBtn
          testID="decision-confirm"
          // With nothing marked nothing happens, so there is nothing to hold.
          held={on.length ? ask : undefined}
          disabled={label === null}
          label={
            label ?? (over > 0 ? t("decisions.tooMany", { count: over }) : t("decisions.chooseOne"))
          }
          onPress={() => onAnswer(on)}
        />
        {other}
      </AnswerRow>
    </>
  )
}

function RoundBtn({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: string
  label: string
  disabled: boolean
  onPress: () => void
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        width: 48,
        height: 48,
        borderRadius: 24,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: c.nest,
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Ph name={icon} size={18} color={c.text} />
    </Pressable>
  )
}

function Amount({ ask, question, onAnswer, other }: ControlProps<"amount">) {
  const c = useColors()
  const { t } = useTranslation()
  const [raw, setRaw] = useState(String(ask.recommended))
  const n = raw.trim() === "" ? Number.NaN : Number(raw.replace(",", "."))
  const label = confirmLabel(ask, n)
  const move = (steps: number) => {
    const from = Number.isFinite(n) ? n : ask.recommended
    const next = Math.min(ask.max, Math.max(ask.min, from + steps * ask.step))
    setRaw(String(Number(next.toFixed(2))))
  }
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <RoundBtn
          icon="minus"
          label={t("decisions.less")}
          disabled={n <= ask.min}
          onPress={() => move(-1)}
        />
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
          <TextInput
            testID="decision-amount"
            accessibilityLabel={question}
            inputMode="decimal"
            value={raw}
            onChangeText={(text) => setRaw(text.replace(/[^\d.,-]/g, "").slice(0, 9))}
            style={[
              {
                fontFamily: FONT_SERIF,
                fontSize: 44,
                lineHeight: 52,
                color: c.text,
                padding: 0,
                textAlign: "right",
                width: Math.max(2, raw.length) * 27,
              },
              web({ fontVariantNumeric: "lining-nums", outlineColor: c.accent, borderRadius: 8 }),
            ]}
          />
          <T step="base" tone="text2">
            {ask.unit}
          </T>
        </View>
        <RoundBtn
          icon="plus"
          label={t("decisions.more")}
          disabled={n >= ask.max}
          onPress={() => move(1)}
        />
      </View>
      <View accessibilityLiveRegion="polite">
        <T step="base" tone="text2" testID="decision-means">
          {label === null
            ? t("decisions.range", { min: ask.min, max: ask.max })
            : amountMeans(ask, n)}
        </T>
      </View>
      <AnswerRow>
        <AnswerBtn
          testID="decision-confirm"
          held={ask}
          disabled={label === null}
          label={label ?? t("decisions.chooseAmount")}
          onPress={() => onAnswer(n)}
        />
        {other}
      </AnswerRow>
    </>
  )
}

/** On web a row is dragged with the pointer; the arrows work everywhere. @spec DECI-REQ-11 */
function useRowDrag(put: (label: string, to: number) => void) {
  const list = useRef<View>(null)
  const putRef = useRef(put)
  putRef.current = put
  const [dragging, setDragging] = useState<string | null>(null)
  useEffect(() => {
    if (!dragging || Platform.OS !== "web") return
    const move = (e: PointerEvent) => {
      const rows = Array.from((list.current as unknown as HTMLElement).children)
      const at = rows.findIndex((row) => e.clientY < row.getBoundingClientRect().bottom)
      putRef.current(dragging, at < 0 ? rows.length - 1 : at)
    }
    const end = () => setDragging(null)
    document.addEventListener("pointermove", move)
    document.addEventListener("pointerup", end)
    document.addEventListener("pointercancel", end)
    return () => {
      document.removeEventListener("pointermove", move)
      document.removeEventListener("pointerup", end)
      document.removeEventListener("pointercancel", end)
    }
  }, [dragging])
  const grip = (label: string) =>
    Platform.OS === "web" ? { onPointerDown: () => setDragging(label) } : {}
  return { list, dragging, grip }
}

function Arrow({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: string
  label: string
  disabled: boolean
  onPress: () => void
}) {
  const c = useColors()
  const stop =
    Platform.OS === "web"
      ? { onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation() }
      : {}
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      {...stop}
      style={{
        width: 36,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.25 : 1,
      }}
    >
      <Ph name={icon} size={16} color={c.text2} />
    </Pressable>
  )
}

function Order({ ask, onAnswer, other }: ControlProps<"order">) {
  const c = useColors()
  const { t } = useTranslation()
  const [items, setItems] = useState(ask.items)
  const put = (label: string, to: number) =>
    setItems((now) => {
      const from = now.findIndex((i) => i.label === label)
      if (to < 0 || to >= now.length || to === from) return now
      const next = now.filter((i) => i.label !== label)
      next.splice(to, 0, now[from])
      return next
    })
  const { list, dragging, grip } = useRowDrag(put)
  const order = items.map((i) => i.label)
  return (
    <>
      <View ref={list} style={{ gap: 8 }}>
        {items.map((item, i) => (
          <View
            key={item.label}
            testID="decision-item"
            {...grip(item.label)}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                paddingLeft: 16,
                paddingRight: 8,
                paddingVertical: 10,
                borderRadius: 14,
                backgroundColor: dragging === item.label ? c.tint.i.bg : c.nest,
              },
              web({
                cursor: dragging ? "grabbing" : "grab",
                touchAction: "none",
                userSelect: "none",
              }),
            ]}
          >
            <T step="xl" tone="accent" center style={{ width: 18 }}>
              {i + 1}
            </T>
            <TwoLines label={item.label} detail={item.detail} />
            <Arrow
              icon="arrow-up"
              label={t("decisions.up", { name: item.label })}
              disabled={i === 0}
              onPress={() => put(item.label, i - 1)}
            />
            <Arrow
              icon="arrow-down"
              label={t("decisions.down", { name: item.label })}
              disabled={i === items.length - 1}
              onPress={() => put(item.label, i + 1)}
            />
          </View>
        ))}
      </View>
      <AnswerRow>
        <AnswerBtn
          testID="decision-confirm"
          held={ask}
          label={confirmLabel(ask, order) ?? ""}
          onPress={() => onAnswer(order)}
        />
        {other}
      </AnswerRow>
    </>
  )
}

/** @spec DECI-REQ-11 */
export function DecisionControls({
  ask,
  ...props
}: Omit<ControlProps<"yes-no">, "ask"> & { ask: DecisionAsk }) {
  switch (ask.kind) {
    case "yes-no":
      return <YesNo ask={ask} {...props} />
    case "pick-one":
      return <PickOne ask={ask} {...props} />
    case "pick-several":
      return <PickSeveral ask={ask} {...props} />
    case "amount":
      return <Amount ask={ask} {...props} />
    case "order":
      return <Order ask={ask} {...props} />
  }
}
