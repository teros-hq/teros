/**
 * The task panel (TASKW-REQ-10): a task chosen in any view opens here, at the
 * right of the Tasks window, with the task window's own content and actions
 * (the `todo-node` detail). On top: the task's project — choosing it makes
 * the project the window's scope — then pin (open it as its own `todo-node`
 * tab) and close. Below 860 px of window width the panel takes the whole
 * window and its top row starts with Back to the view.
 */
import React from "react"
import { useTranslation } from "react-i18next"
import { Pressable, View, type ViewStyle } from "react-native"
import { useAppSlice } from "../data/todoStore"
import { TodoNodeWindowContent } from "../node/TodoNodeWindowContent"
import { IconBtn, Tx } from "../ui/kit"
import { web } from "../ui/todoFx"
import { useTd } from "../ui/tokens"

/** Under this window width the panel covers the window. @spec TASKW-REQ-10 */
export const PANEL_FULL_BELOW = 860
/** The panel's width beside the view. */
export const PANEL_WIDTH = 400

interface Props {
  appId: string
  workspaceId: string | null
  windowId?: string
  nodeId: string
  /** The panel covers the window (narrow window). */
  full: boolean
  /** The view's name, for Back in the full-window panel. */
  viewLabel: string
  onNavigate: (nodeId: string) => void
  onClose: () => void
  onPin: (nodeId: string) => void
  onOpenProject: (projectId: string) => void
}

/** @spec TASKW-REQ-10 */
export function TaskPanel({ appId, workspaceId, windowId, nodeId, full, viewLabel, onNavigate, onClose, onPin, onOpenProject }: Props) {
  const td = useTd()
  const { t } = useTranslation()
  const project = useAppSlice(appId, (s) => s.index.byId.get(nodeId)?.project)
  return (
    <View
      testID="task-panel"
      style={[
        { backgroundColor: td.sheet, minHeight: 0 },
        full
          ? { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, zIndex: 60 }
          : { width: PANEL_WIDTH, flexShrink: 0, borderLeftWidth: 1, borderLeftColor: td.borderStrong },
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 10, paddingHorizontal: full ? 10 : 16, paddingBottom: 2 }}>
        {full ? (
          <Pressable
            testID="task-panel-back"
            accessibilityRole="button"
            accessibilityLabel={t("tasks.panel.back", { view: viewLabel })}
            onPress={onClose}
            style={({ hovered }: any) => [
              { flexDirection: "row", alignItems: "center", gap: 4, height: 28, paddingHorizontal: 8, borderRadius: 100, backgroundColor: hovered ? td.wash2 : "transparent" },
              web({ cursor: "pointer" }) as ViewStyle,
            ]}
          >
            <Tx s={13} lh={16} c={td.text2}>{`← ${viewLabel}`}</Tx>
          </Pressable>
        ) : null}
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row" }}>
          {project ? (
            <Pressable
              testID="task-panel-project"
              accessibilityRole="link"
              onPress={() => onOpenProject(project.nodeId)}
              style={({ hovered }: any) => [
                { paddingVertical: 2, paddingHorizontal: 6, marginLeft: -6, borderRadius: 6, backgroundColor: hovered ? td.iBg : "transparent", minWidth: 0, flexShrink: 1 },
                web({ cursor: "pointer" }) as ViewStyle,
              ]}
            >
              <Tx s={13} lh={18} c={td.accent} lines={1}>{`◆ ${project.name}`}</Tx>
            </Pressable>
          ) : (
            <Tx s={13} lh={18} c={td.text3}>
              {t("tasks.panel.noProject")}
            </Tx>
          )}
        </View>
        <IconBtn icon="push-pin" label={t("tasks.panel.pin")} color={td.text2} onPress={() => onPin(nodeId)} />
        {full ? null : <IconBtn icon="x" label={t("tasks.panel.close")} color={td.text2} onPress={onClose} />}
      </View>
      <TodoNodeWindowContent
        windowId={windowId}
        workspaceId={workspaceId ?? undefined}
        appId={appId}
        nodeId={nodeId}
        host={{ navigate: onNavigate, close: onClose }}
      />
    </View>
  )
}
