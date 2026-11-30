/**
 * For you (TASKW-REQ-4): what waits for the person viewing — Asking you,
 * Waiting for your review, Your tasks — each row with its project.
 */
import React, { useMemo } from "react"
import { useTranslation } from "react-i18next"
import { ScrollView, View } from "react-native"
import { useAppSlice } from "../data/todoStore"
import { usePeople } from "../data/usePeople"
import type { TreeNode } from "../model/types"
import { Eyebrow, Tx } from "../ui/kit"
import { useTd } from "../ui/tokens"
import { TaskLine } from "./TaskLine"
import { forYouGroups } from "./viewsModel"

interface Props {
  appId: string
  workspaceId: string | null
  /** The task open in the panel, if any. */
  selectedId: string | null
  onOpenTask: (id: string) => void
  /** Controls at the end of a row (the complete action, TASKW-REQ-16). */
  rowEnd?: (node: TreeNode) => React.ReactNode
}

/** @spec TASKW-REQ-4 */
export function ForYouView({ appId, workspaceId, selectedId, onOpenTask, rowEnd }: Props) {
  const td = useTd()
  const { t } = useTranslation()
  const index = useAppSlice(appId, (s) => s.index)
  const { me, find } = usePeople(workspaceId)
  const groups = useMemo(() => forYouGroups(index, me), [index, me])
  const sections: Array<{ key: keyof typeof groups; label: string }> = [
    { key: "asking", label: t("tasks.forYou.asking") },
    { key: "review", label: t("tasks.forYou.review") },
    { key: "mine", label: t("tasks.forYou.mine") },
  ]
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingTop: 8 }}>
      <View style={{ width: "100%", maxWidth: 760, alignSelf: "center" }}>
        {sections.map((s, i) => (
          <View key={s.key} testID={`for-you-${s.key}`}>
            <Eyebrow first={i === 0} count={String(groups[s.key].length)} style={{ paddingHorizontal: 10 }}>
              {s.label}
            </Eyebrow>
            {groups[s.key].length === 0 ? (
              <Tx s={13} lh={18} c={td.text3} style={{ paddingHorizontal: 10, paddingVertical: 6 }}>
                {t("tasks.forYou.nothing")}
              </Tx>
            ) : (
              groups[s.key].map((n) => (
                <TaskLine key={n.nodeId} node={n} assignee={find(n.assignee)} selected={selectedId === n.nodeId} onOpen={onOpenTask} end={rowEnd?.(n)} />
              ))
            )}
          </View>
        ))}
      </View>
    </ScrollView>
  )
}
