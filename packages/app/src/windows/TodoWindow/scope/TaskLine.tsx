/**
 * One task as a line of a list (the mock's `.row`): state dot, title, its
 * project as a chip, the assignee's avatar. Choosing it opens the task.
 * Used by For you (TASKW-REQ-4).
 */
import React from "react"
import { useTranslation } from "react-i18next"
import { Pressable, View, type ViewStyle } from "react-native"
import { Ph } from "../../../components/ui/ds"
import type { Person } from "../data/usePeople"
import { PersonAvatar } from "../node/AssignChip"
import type { TreeNode } from "../model/types"
import { Dot, Tx } from "../ui/kit"
import { web } from "../ui/todoFx"
import { useTd } from "../ui/tokens"

/** The project chip (`.chip.proj`): ◆ and the project's name on the accent wash. @spec TASKW-REQ-4 */
export function ProjectChip({ name }: { name: string }) {
  const td = useTd()
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, height: 20, borderRadius: 100, backgroundColor: td.iBg, flexShrink: 1, minWidth: 0 }}>
      <Tx s={12} lh={14} c={td.text} lines={1}>
        {`◆ ${name}`}
      </Tx>
    </View>
  )
}

/** The complete action at the end of a list row (TASKW-REQ-16): a round check. */
export function CompleteBtn({ title, onPress }: { title: string; onPress: () => void }) {
  const td = useTd()
  const { t } = useTranslation()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("tasks.complete", { title })}
      onPress={(e: any) => {
        e?.stopPropagation?.()
        onPress()
      }}
      style={({ hovered }: any) => [
        { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: hovered ? td.controlBg : "transparent" },
        web({ cursor: "pointer" }) as ViewStyle,
      ]}
    >
      {({ hovered }: any) => <Ph name="check-circle" size={16} color={hovered ? td.green : td.text3} />}
    </Pressable>
  )
}

interface Props {
  node: TreeNode
  assignee?: Person
  selected: boolean
  onOpen: (id: string) => void
  /** Controls at the end of the line (the complete action). */
  end?: React.ReactNode
}

/** @spec TASKW-REQ-4 */
export function TaskLine({ node, assignee, selected, onOpen, end }: Props) {
  const td = useTd()
  const { t } = useTranslation()
  return (
    <Pressable
      testID={`task-line-${node.nodeId}`}
      accessibilityRole="button"
      accessibilityLabel={`${node.text} · ${node.state ? t(`todo.state.${node.state}`) : ""}`}
      onPress={() => onOpen(node.nodeId)}
      style={({ hovered }: any) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingVertical: 7,
          paddingHorizontal: 10,
          borderRadius: 10,
          minWidth: 0,
          backgroundColor: selected ? td.iBg : hovered ? td.wash2 : "transparent",
        },
        web({ cursor: "pointer", transition: "background .12s" }) as ViewStyle,
      ]}
    >
      <Dot state={node.state} running={node.running} reviewing={node.reviewRunning} />
      <Tx s={13.5} lh={18} c={td.text} lines={1} style={{ flex: 1, minWidth: 0 }}>
        {node.text}
      </Tx>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, maxWidth: "45%" }}>
        {node.project ? <ProjectChip name={node.project.name} /> : null}
        <View style={{ width: 18, alignItems: "center" }} accessibilityLabel={assignee?.name}>
          {assignee ? <PersonAvatar person={assignee} size={18} /> : null}
        </View>
        {end}
      </View>
    </Pressable>
  )
}
