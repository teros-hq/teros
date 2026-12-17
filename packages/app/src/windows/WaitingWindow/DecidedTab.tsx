/** "Decided": every decision taken, by people and by agents (WAIT-REQ-6). */
import type { DecisionCard, DecisionTopic } from "@teros/shared"
import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { LazyDecisionCard } from "../../components/decisions/LazyDecisionCard"
import { Btn, ChipBtn, Field, T } from "../../components/ui/ds"
import { ListRow } from "../../components/waiting/ListRow"
import { shortName, whenAgo } from "../../components/waiting/waitingText"
import { getDateLocale } from "../../i18n"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useAuthStore } from "../../store/authStore"
import { Alone, Split } from "./Split"

const TYPING_MS = 250

/** The decisions taken that match, read again when one changes. */
function useDecided(workspaceId: string, topic: string | null, text: string) {
  const [decisions, setDecisions] = useState<DecisionCard[] | null>(null)
  const [failed, setFailed] = useState(false)
  const load = useCallback(async () => {
    try {
      const result = await getTerosClient().decision.list({
        workspaceId,
        status: ["approved", "rejected", "replaced"],
        ...(topic ? { topic } : {}),
        ...(text ? { text } : {}),
      })
      setDecisions(result.decisions)
      setFailed(false)
    } catch (e) {
      console.error("[waiting] could not load the decisions", e)
      setFailed(true)
    }
  }, [workspaceId, topic, text])
  useEffect(() => {
    const client = getTerosClient()
    const soon = setTimeout(load, text ? TYPING_MS : 0)
    client.on("decision.changed", load)
    return () => {
      clearTimeout(soon)
      client.off("decision.changed", load)
    }
  }, [load, text])
  return { decisions, failed, load }
}

/** @spec WAIT-REQ-6 */
export function DecidedTab({
  workspaceId,
  narrow,
  topics,
}: {
  workspaceId: string
  narrow: boolean
  topics: DecisionTopic[]
}) {
  const { t } = useTranslation()
  const me = useAuthStore((s) => s.user?.userId)
  const [topic, setTopic] = useState<string | null>(null)
  const [text, setText] = useState("")
  const [chosen, setChosen] = useState<string | null>(null)
  const { decisions, failed, load } = useDecided(workspaceId, topic, text.trim())

  if (!decisions) {
    if (!failed) return null
    return (
      <Alone title={t("waiting.loadFailed")}>
        <Btn variant="sec" onPress={() => void load()}>
          {t("waiting.retry")}
        </Btn>
      </Alone>
    )
  }
  const filtered = !!topic || !!text.trim()
  if (!decisions.length && !filtered) return <Alone title={t("waiting.decided.noneYet")} />

  const picked = decisions.find((d) => d.decisionId === chosen)
  const current = picked ?? decisions[0]
  const under = (d: DecisionCard) => {
    if (!d.answer) return ""
    const when = whenAgo(d.resolvedAt ?? d.answer.at, t, getDateLocale())
    if (d.status === "replaced") return t("waiting.decided.replaced", { when })
    const { by } = d.answer
    const name = by.kind === "user" && by.id === me ? t("decisions.you") : shortName(by.name)
    return t("waiting.by", { name, when })
  }
  const chip = (id: string | null, label: string) => (
    <ChipBtn
      key={id ?? "all"}
      testID={`waiting-topic-${id ?? "all"}`}
      on={topic === id}
      aria-pressed={topic === id}
      onPress={() => {
        setTopic(id)
        setChosen(null)
      }}
    >
      {label}
    </ChipBtn>
  )
  return (
    <Split
      narrow={narrow}
      open={!!picked}
      onBack={() => setChosen(null)}
      list={
        <>
          <Field
            testID="waiting-search"
            accessibilityLabel={t("waiting.decided.searchLabel")}
            placeholder={t("waiting.decided.search")}
            value={text}
            onChangeText={setText}
          />
          {topics.length ? (
            <View
              accessibilityLabel={t("waiting.decided.topics")}
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
            >
              {chip(null, t("waiting.decided.all"))}
              {topics.map((x) => chip(x.topicId, x.name))}
            </View>
          ) : null}
          <View style={{ gap: 2 }}>
            {decisions.map((d) => (
              <ListRow
                key={d.decisionId}
                testID={`decided-row-${d.decisionId}`}
                on={d === current && !(narrow && !picked)}
                faded={d.status === "replaced"}
                onPress={() => setChosen(d.decisionId)}
              >
                <T step="sm" tone="text2" numberOfLines={2}>
                  {d.question}
                </T>
                <T step="base" numberOfLines={2}>
                  {d.answer?.decided}
                </T>
                <T step="sm" tone="text2">
                  {under(d)}
                </T>
              </ListRow>
            ))}
            {decisions.length ? null : (
              <T step="sm" tone="text2" style={{ padding: 12 }}>
                {t("waiting.decided.none")}
              </T>
            )}
          </View>
        </>
      }
      detail={
        current ? (
          <LazyDecisionCard
            key={current.decisionId}
            workspaceId={workspaceId}
            decisionId={current.decisionId}
            place="window"
          />
        ) : null
      }
    />
  )
}
