/**
 * "Pablo has decided", in the conversation that asked: the notice that an
 * answer is final, with the question and what was chosen. Nobody wrote it, so
 * it is not a bubble of the person (DECI-REQ-4).
 */
import type { AppRequestAnswered, DecisionAnswered } from "@teros/shared"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { getDateLocale } from "../../i18n"
import { colors as semantic } from "../mca/primitives/colors"
import { useColors } from "../mca/primitives/useColors"
import { Ph, T } from "../ui/ds"

/** What a conversation is told when the person answers something it asked. */
function Notice({
  title,
  at,
  denied = false,
  children,
}: {
  title: string
  at: Date
  denied?: boolean
  children?: ReactNode
}) {
  const c = useColors()
  return (
    <View
      testID="decision-notice"
      style={{
        width: "100%",
        gap: 10,
        paddingHorizontal: 16,
        paddingVertical: 14,
        borderRadius: 16,
        backgroundColor: c.wash,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Ph
          name={denied ? "x" : "check"}
          size={14}
          weight="bold"
          color={denied ? c.text3 : semantic.green}
        />
        <T step="sm" tone="text2" style={{ flex: 1, minWidth: 0 }}>
          {title}
        </T>
        <T step="codenote" tone="text3">
          {at.toLocaleTimeString(getDateLocale(), { hour: "2-digit", minute: "2-digit" })}
        </T>
      </View>
      {children}
    </View>
  )
}

/** @spec DECI-REQ-4 */
export function DecisionNotice({ data, at }: { data: DecisionAnswered; at: Date }) {
  const { t } = useTranslation()
  return (
    <Notice title={t("decisions.hasDecided", { name: data.by.name })} at={at}>
      {data.decisions.map((d) => (
        <View key={d.decisionId} style={{ gap: 2 }}>
          <T step="sm" tone="text2" selectable>
            {d.question}
          </T>
          <T step="base" selectable>
            {d.decided}
          </T>
        </View>
      ))}
    </Notice>
  )
}

/** How the request of an app ended. @spec PREQ-REQ-9 */
export function AppRequestNotice({ data, at }: { data: AppRequestAnswered; at: Date }) {
  const { t } = useTranslation()
  return (
    <Notice
      title={t(`requests.notice.${data.status}`, { name: data.by.name, app: data.app })}
      at={at}
      denied={data.status === "refused"}
    >
      {data.said ? (
        <T step="base" selectable>
          {data.said}
        </T>
      ) : null}
    </Notice>
  )
}
