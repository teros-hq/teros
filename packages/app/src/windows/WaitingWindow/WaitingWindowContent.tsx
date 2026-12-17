/**
 * "Waiting for you": what needs the person in a workspace, the decisions taken
 * and who takes them (docs/specs/client/waiting-for-you.md). The look is the
 * approved mock-up.
 */
import type { DecisionTopic } from "@teros/shared"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useWindowDimensions, View } from "react-native"
import { useColors } from "../../components/mca/primitives/useColors"
import { PTabs, T } from "../../components/ui/ds"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { DecidedTab } from "./DecidedTab"
import type { WaitingWindowProps } from "./definition"
import { type Answers, PendingTab } from "./PendingTab"
import { NARROW } from "./Split"
import { WhoDecidesTab } from "./WhoDecidesTab"

const TABS = ["pending", "decided", "who"] as const
type Tab = (typeof TABS)[number]

function useTopics(workspaceId: string | undefined) {
  const [topics, setTopics] = useState<DecisionTopic[]>([])
  const load = useCallback(async () => {
    if (!workspaceId) return
    try {
      setTopics((await getTerosClient().decision.topics(workspaceId)).topics)
    } catch (e) {
      console.error("[waiting] could not load the topics", e)
    }
  }, [workspaceId])
  useEffect(() => {
    const client = getTerosClient()
    void load()
    client.on("decision.topics_changed", load)
    client.on("connected", load)
    return () => {
      client.off("decision.topics_changed", load)
      client.off("connected", load)
    }
  }, [load])
  return { topics, reload: load }
}

/** @spec WAIT-REQ-3 */
export function WaitingWindowContent({
  workspaceId: own,
  pick,
}: WaitingWindowProps & { windowId: string }) {
  const { t } = useTranslation()
  const c = useColors()
  const active = useWorkspaceStore((s) => s.activeWorkspaceId)
  const workspaceId = own ?? active ?? undefined
  const { width: screen } = useWindowDimensions()
  const [width, setWidth] = useState(0)
  const narrow = (width || screen) < NARROW
  const [tab, setTab] = useState<Tab>("pending")
  const { topics, reload } = useTopics(workspaceId)
  const [outcomes, setOutcomes] = useState<Answers["outcomes"]>({})
  const answers = useMemo<Answers>(
    () => ({
      outcomes,
      onAnswered: (row, outcome) =>
        setOutcomes((now) => ({ ...now, [row.id]: { since: row.since, outcome } })),
    }),
    [outcomes],
  )
  useEffect(() => {
    if (pick) setTab("pending")
  }, [pick])

  const other = () => {
    if (!workspaceId || tab === "pending") return null
    return tab === "decided" ? (
      <DecidedTab workspaceId={workspaceId} narrow={narrow} topics={topics} />
    ) : (
      <WhoDecidesTab
        workspaceId={workspaceId}
        narrow={narrow}
        topics={topics}
        onSaved={() => void reload()}
      />
    )
  }
  return (
    <View
      testID="waiting-window"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ flex: 1, minHeight: 0, backgroundColor: c.bgSheet }}
    >
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          columnGap: 24,
          rowGap: 12,
          paddingHorizontal: narrow ? 16 : 24,
          paddingTop: narrow ? 16 : 20,
          paddingBottom: 18,
        }}
      >
        <T step="xl" accessibilityRole="header">
          {t("waiting.title")}
        </T>
        <PTabs
          value={tab}
          onChange={setTab}
          items={TABS.map((key) => ({ key, label: t(`waiting.tabs.${key}`) }))}
        />
      </View>
      {/* Always mounted: what was answered stays in the list while the window is open. */}
      <View style={tab === "pending" ? { flex: 1, minHeight: 0 } : { display: "none" }}>
        <PendingTab
          key={workspaceId}
          workspaceId={workspaceId}
          narrow={narrow}
          pick={pick}
          answers={answers}
        />
      </View>
      {other()}
    </View>
  )
}
