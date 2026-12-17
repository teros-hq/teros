/** "Pending": the list of what waits and the card where it is answered (WAIT-REQ-3, WAIT-REQ-4, WAIT-REQ-5). */
import { sortWaiting } from "@teros/shared"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { Btn, ChipBtn } from "../../components/ui/ds"
import { useWaiting, type WaitingRow } from "../../components/waiting/useWaiting"
import { type Outcome, WaitingCard } from "../../components/waiting/WaitingCard"
import { WaitingItemRow } from "../../components/waiting/WaitingItemRow"
import { refreshWaiting } from "../../components/waiting/waitingStore"
import { agentsOf } from "../../components/waiting/waitingText"
import { Alone, Split } from "./Split"

/** What was answered here, kept while the window is open. */
export interface Answers {
  /** `since` is that of the item answered: if it waits again, it is another one. */
  outcomes: Record<string, { since: number; outcome: Outcome }>
  onAnswered: (row: WaitingRow, outcome: Outcome) => void
}

/**
 * What waits, plus what has stopped waiting since the window was opened: an
 * answered item keeps its place, checked. @spec WAIT-REQ-2, WAIT-REQ-5
 */
function useRows(workspaceId: string | undefined, { outcomes }: Answers) {
  const { rows: live, loaded, failed } = useWaiting(workspaceId)
  const seen = useRef(new Map<string, WaitingRow>())
  for (const row of live) seen.current.set(row.id, row)
  const waits = new Set(live.filter((r) => outcomes[r.id]?.since !== r.since).map((r) => r.id))
  return { rows: sortWaiting([...seen.current.values()]), waits, loaded, failed }
}

/** Several agents can wait for the same app: it is found under each one. @spec PREQ-REQ-10 */
const asks = (row: WaitingRow, agentId: string) =>
  agentsOf(row).some((a) => a.agentId === agentId)

/** One chip per agent with something waiting. @spec WAIT-REQ-4 */
function Agents({
  rows,
  waits,
  value,
  onChange,
}: {
  rows: WaitingRow[]
  waits: Set<string>
  value: string | null
  onChange: (agentId: string | null) => void
}) {
  const { t } = useTranslation()
  const agents = new Map(rows.flatMap((r) => agentsOf(r).map((a) => [a.agentId, a.name])))
  if (agents.size < 2) return null
  const count = (agentId: string | null) =>
    rows.filter((r) => waits.has(r.id) && (!agentId || asks(r, agentId))).length
  const chip = (agentId: string | null, label: string) => (
    <ChipBtn
      key={agentId ?? "all"}
      testID={`waiting-agent-${agentId ?? "all"}`}
      on={value === agentId}
      aria-pressed={value === agentId}
      count={count(agentId)}
      onPress={() => onChange(agentId)}
    >
      {label}
    </ChipBtn>
  )
  return (
    <View
      accessibilityLabel={t("waiting.filter")}
      style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
    >
      {chip(null, t("waiting.all"))}
      {[...agents].map(([id, name]) => chip(id, name.split(" ")[0]))}
    </View>
  )
}

export function PendingTab({
  workspaceId,
  narrow,
  pick,
  answers,
}: {
  workspaceId: string | undefined
  narrow: boolean
  pick?: { id: string; n: number }
  answers: Answers
}) {
  const { t } = useTranslation()
  const { rows, waits, loaded, failed } = useRows(workspaceId, answers)
  const [agentId, setAgentId] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string | null>(pick?.id ?? null)
  // Asked for from outside (Home), with the window already open.
  useEffect(() => {
    if (!pick) return
    setAgentId(null)
    setChosen(pick.id)
  }, [pick])

  const list = rows.filter((r) => !agentId || asks(r, agentId))
  const picked = list.find((r) => r.id === chosen)
  // The first one is on screen until another is chosen, also once it is answered.
  const first = useRef<string | null>(null)
  if (!list.some((r) => r.id === first.current)) first.current = list[0]?.id ?? null
  const current = picked ?? list.find((r) => r.id === first.current)

  const { onAnswered } = answers
  const latest = useRef(current)
  latest.current = current
  const answered = useCallback(
    (outcome: Outcome) => {
      if (!latest.current) return
      // It stays on screen, saying how it ended: the list has the ones that still wait.
      setChosen(latest.current.id)
      onAnswered(latest.current, outcome)
      refreshWaiting()
    },
    [onAnswered],
  )

  if (!loaded && !rows.length) {
    if (!failed) return null
    return (
      <Alone title={t("waiting.loadFailed")}>
        <Btn variant="sec" onPress={refreshWaiting}>
          {t("waiting.retry")}
        </Btn>
      </Alone>
    )
  }
  if (!current) return <Alone title={t("waiting.emptyTitle")} text={t("waiting.emptyText")} />
  return (
    <Split
      narrow={narrow}
      open={!!picked}
      onBack={() => setChosen(null)}
      list={
        <>
          <Agents
            rows={rows}
            waits={waits}
            value={agentId}
            onChange={(id) => {
              setAgentId(id)
              setChosen(null)
              first.current = null
            }}
          />
          <View style={{ gap: 6 }}>
            {list.map((row) => (
              <WaitingItemRow
                key={row.id}
                row={row}
                on={row === current && !(narrow && !picked)}
                waits={waits.has(row.id)}
                outcome={answers.outcomes[row.id]?.outcome}
                onPress={() => setChosen(row.id)}
              />
            ))}
          </View>
        </>
      }
      detail={
        <>
          <WaitingCard
            key={current.id}
            row={current}
            answered={!waits.has(current.id)}
            outcome={answers.outcomes[current.id]?.outcome ?? null}
            onAnswered={answered}
          />
        </>
      }
    />
  )
}
