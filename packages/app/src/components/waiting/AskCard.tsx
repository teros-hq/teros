/**
 * The card of something that waits for a person: the company and who asks, a
 * link to where it comes from, what is asked and how to answer it. Decisions
 * and everything else in "Waiting for you" are drawn with it (DECI-REQ-12).
 */
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { Avatar } from "../Avatar"
import { useColors } from "../mca/primitives/useColors"
import { Btn, Card, T } from "../ui/ds"
import { namesOf, shortName } from "./waitingText"

export interface Asker {
  name: string
  role: string | null
  avatarUrl: string | null
  isAgent: boolean
}

/** Where it comes from, and how to go there. */
export interface Origin {
  kind: "conversation" | "task"
  open: () => void
}

export function AskHead({
  company,
  askers,
  origin,
}: {
  company: string
  /** None when a person left it for themselves. */
  askers: Asker[]
  origin: Origin | null
}) {
  const { t } = useTranslation()
  const faces: Asker[] = askers.length
    ? askers
    : [{ name: company, role: null, avatarUrl: null, isAgent: false }]
  const names = namesOf(askers.map((a) => (askers.length > 1 ? shortName(a.name) : a.name)))
  const role = askers.length === 1 ? askers[0].role : null
  const name = origin ? t(`decisions.origin.${origin.kind}`) : ""
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <View style={{ flexDirection: "row" }}>
        {faces.map((face, i) => (
          <View key={`${face.name}-${i}`} style={i ? { marginLeft: -10 } : undefined}>
            <Avatar
              name={face.name}
              imageUrl={face.avatarUrl ?? undefined}
              size={36}
              isAgent={face.isAgent}
            />
          </View>
        ))}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T step="base" ellipsis>
          {company}
        </T>
        {names ? (
          <T step="sm" tone="text2" ellipsis>
            {role ? `${names}, ${role}` : names}
          </T>
        ) : null}
      </View>
      {origin ? (
        <Btn
          testID="decision-origin"
          variant="ghost"
          size="sm"
          iconRight="arrow-up-right"
          accessibilityLabel={t("decisions.origin.open", { name })}
          onPress={origin.open}
          style={{ marginRight: -8 }}
        >
          {name}
        </Btn>
      ) : null}
    </View>
  )
}

/** The sheet every one of these cards is drawn on; `quiet` once nothing is asked any more. */
export function AskSheet({
  children,
  testID,
  quiet = false,
}: {
  children: ReactNode
  testID: string
  quiet?: boolean
}) {
  const c = useColors()
  return (
    <Card
      pad={20}
      nested={quiet}
      bg={quiet ? c.wash : undefined}
      style={{ width: "100%", maxWidth: 600 }}
    >
      <View testID={testID} style={{ gap: 16 }}>
        {children}
      </View>
    </Card>
  )
}
