/** "Who decides": each topic and who takes its decisions (WAIT-REQ-7). */
import type { DecisionDecider, DecisionTopic } from "@teros/shared"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { ScrollView, View } from "react-native"
import { useColors } from "../../components/mca/primitives/useColors"
import { Select, type SelectOption, T } from "../../components/ui/ds"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useNavbarStore } from "../../store/navbarStore"
import { usePeople } from "../TodoWindow/data/usePeople"
import { Alone } from "./Split"

/** The owner and the admins, which is who decides a topic without a decider. */
const ADMINS = "admins"

const keyOf = (d: DecisionDecider | null) =>
  !d ? ADMINS : d.kind === "agent" ? `agent:${d.agentId}` : `user:${d.userIds.join(",")}`

const deciderOf = (key: string): DecisionDecider | null => {
  if (key === ADMINS) return null
  const at = key.indexOf(":")
  const id = key.slice(at + 1)
  return key.slice(0, at) === "agent"
    ? { kind: "agent", agentId: id }
    : { kind: "people", userIds: id.split(",") }
}

function Topic({
  topic,
  canChange,
  people,
  onSaved,
}: {
  topic: DecisionTopic
  canChange: boolean
  people: ReturnType<typeof usePeople>
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const c = useColors()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const value = keyOf(topic.decider)

  const named = (group: string, kind: "user" | "agent"): SelectOption[] =>
    people.people
      .filter((p) => p.kind === kind)
      .map((p) => ({
        value: `${kind}:${p.id}`,
        label: kind === "user" && p.id === people.me ? t("decisions.you") : p.name,
        group,
      }))
  const options: SelectOption[] = [
    { value: ADMINS, label: t("waiting.who.admins") },
    ...named(t("waiting.who.people"), "user"),
    ...(topic.peopleOnly ? [] : named(t("waiting.who.agents"), "agent")),
  ]
  // Several people, or somebody who is not in the list of the workspace.
  if (!options.some((o) => o.value === value)) {
    const ids = value.slice(value.indexOf(":") + 1).split(",")
    const names = ids.map((id) => people.people.find((p) => p.id === id)?.name ?? id)
    options.push({ value, label: names.join(", ") })
  }

  const change = async (key: string) => {
    setSaving(true)
    setFailed(false)
    try {
      await getTerosClient().decision.setDecider(topic, deciderOf(key))
      onSaved()
    } catch (e) {
      console.error("[waiting] could not change who decides", topic.topicId, e)
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }
  return (
    <View
      testID={`waiting-decider-${topic.topicId}`}
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 12,
        paddingVertical: 14,
        borderTopWidth: 1,
        borderTopColor: c.border,
      }}
    >
      <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
        <T step="base">{topic.name}</T>
        {topic.peopleOnly ? (
          <T step="sm" tone="text2">
            {t("waiting.alwaysPerson")}
          </T>
        ) : null}
        {failed ? (
          <T step="sm" tone="danger" accessibilityRole="alert">
            {t("waiting.failed")}
          </T>
        ) : null}
      </View>
      {canChange ? (
        <Select
          testID={`waiting-decider-select-${topic.topicId}`}
          label={t("waiting.who.label", { topic: topic.name })}
          value={value}
          options={options}
          onChange={(key) => void change(key)}
          disabled={saving}
        />
      ) : (
        <T step="base" tone="text2">
          {options.find((o) => o.value === value)?.label}
        </T>
      )}
    </View>
  )
}

/** @spec WAIT-REQ-7 */
export function WhoDecidesTab({
  workspaceId,
  narrow,
  topics,
  onSaved,
}: {
  workspaceId: string
  narrow: boolean
  topics: DecisionTopic[]
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const people = usePeople(workspaceId)
  const role = useNavbarStore((s) => s.workspaces.find((w) => w.workspaceId === workspaceId)?.role)
  if (!topics.length) return <Alone title={t("waiting.who.none")} />
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingHorizontal: narrow ? 16 : 24, paddingBottom: 32 }}
    >
      <View style={{ maxWidth: 680, gap: 20 }}>
        <T step="base" tone="text2">
          {t("waiting.who.lead")}
        </T>
        <View>
          {topics.map((topic) => (
            <Topic
              key={topic.topicId}
              topic={topic}
              canChange={role === "owner" || role === "admin"}
              people={people}
              onSaved={onSaved}
            />
          ))}
        </View>
      </View>
    </ScrollView>
  )
}
