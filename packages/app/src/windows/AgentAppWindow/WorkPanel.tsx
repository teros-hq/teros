/**
 * A task or a decision of Teros over an app's window, opened by a link inside
 * the app. Teros draws it outside the app's frame, so the app cannot read it
 * nor press in it, and the app's window stays mounted below as it was.
 *
 * @spec AAWORK-REQ-5, AAWORK-REQ-6
 */
import type { WorkTarget } from "@teros/shared"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { type LayoutChangeEvent, ScrollView, View } from "react-native"
import { LazyDecisionCard } from "../../components/decisions/LazyDecisionCard"
import { useColors } from "../../components/mca/primitives/useColors"
import { EmptyState, IconBtn } from "../../components/ui/ds"
import { useTilingStore } from "../../store/tilingStore"
import { useTodoApp } from "../TodoWindow/data/useTodoApp"
import { useTd } from "../TodoWindow/ui/tokens"
import { openTasks } from "../TodoWindow/scope/openTasks"
import { PANEL_FULL_BELOW, PANEL_WIDTH, TaskPanel } from "../TodoWindow/scope/TaskPanel"

interface Props {
  target: WorkTarget
  /** What Back returns to when the panel covers the window. */
  appName: string
  windowId: string
  onClose: () => void
}

export default function WorkPanel({ target, appName, windowId, onClose }: Props) {
  const c = useColors()
  const [width, setWidth] = useState(0)
  const full = width > 0 && width < PANEL_FULL_BELOW
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)
  return (
    <View
      testID="work-panel"
      pointerEvents="box-none"
      onLayout={onLayout}
      style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 60, alignItems: "flex-end" }}
    >
      <View
        style={{
          width: full ? "100%" : PANEL_WIDTH,
          flex: 1,
          minHeight: 0,
          flexDirection: "row",
          backgroundColor: c.bgSheet,
        }}
      >
        {target.kind === "task" ? (
          <Task target={target} full={full} appName={appName} windowId={windowId} onClose={onClose} />
        ) : (
          <Decision target={target} full={full} onClose={onClose} />
        )}
      </View>
    </View>
  )
}

function Decision({ target, full, onClose }: Pick<Props, "target" | "onClose"> & { full: boolean }) {
  const td = useTd()
  return (
    <View style={{ flex: 1, minWidth: 0, borderLeftWidth: full ? 0 : 1, borderLeftColor: td.borderStrong }}>
      <CloseRow onClose={onClose} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingTop: 4 }}>
        <LazyDecisionCard workspaceId={target.workspaceId} decisionId={target.id} place="window" />
      </ScrollView>
    </View>
  )
}

function Task({ target, full, appName, windowId, onClose }: Props & { full: boolean }) {
  const { t } = useTranslation()
  const { workspaceId } = target
  const { appId, status } = useTodoApp({ workspaceId })
  // Moving to another task stays in the panel.
  const [nodeId, setNodeId] = useState(target.id)
  if (status === "resolving") return null
  if (!appId) {
    return (
      <View style={{ flex: 1, minWidth: 0 }}>
        <CloseRow onClose={onClose} />
        <EmptyState icon="list-checks" title={t("todo.empty.missingTitle")} text={t("todo.empty.missingBody")} />
      </View>
    )
  }
  return (
    <TaskPanel
      appId={appId}
      workspaceId={workspaceId}
      windowId={windowId}
      nodeId={nodeId}
      full={full}
      viewLabel={appName}
      onNavigate={setNodeId}
      onClose={onClose}
      onPin={(id) => {
        onClose()
        useTilingStore
          .getState()
          .openWindow("todo-node", { workspaceId, appId, nodeId: id }, { preview: true, pin: true, sourceWindowId: windowId })
      }}
      onOpenProject={(scopeId) => openTasks(workspaceId, { scopeId })}
    />
  )
}

function CloseRow({ onClose }: Pick<Props, "onClose">) {
  const { t } = useTranslation()
  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingTop: 10, paddingHorizontal: 16 }}>
      <IconBtn
        testID="work-panel-close"
        icon="x"
        plain
        title={t("tasks.panel.close")}
        accessibilityLabel={t("tasks.panel.close")}
        onPress={onClose}
      />
    </View>
  )
}
