/**
 * The Tasks window's top bar (approved mock, TASKW): Back when the window has
 * history, the breadcrumb of the scope at the left — workspace › … › scope,
 * every element a button that changes the scope — and the pill view
 * switcher at the right with the views the scope offers.
 */
import React from "react"
import { useTranslation } from "react-i18next"
import { Pressable, View, type ViewStyle } from "react-native"
import { PTabs } from "../../../components/ui/ds"
import type { TreeNode } from "../model/types"
import { IconBtn, Tx } from "../ui/kit"
import { web } from "../ui/todoFx"
import { useTd } from "../ui/tokens"
import type { TasksView } from "./scopeModel"

interface Props {
  workspaceName: string
  crumbs: TreeNode[]
  /** The views the scope offers, in order; empty while the scope is unknown. */
  views: readonly TasksView[]
  view: TasksView | null
  canGoBack: boolean
  onBack: () => void
  onScope: (scopeId: string | null) => void
  onView: (view: TasksView) => void
}

/**
 * @spec TASKW-REQ-1
 * @spec TASKW-REQ-3
 */
export function TasksBar({ workspaceName, crumbs, views, view, canGoBack, onBack, onScope, onView }: Props) {
  const td = useTd()
  const { t } = useTranslation()
  const items: Array<{ id: string | null; label: string; project: boolean }> = [
    { id: null, label: workspaceName, project: false },
    ...crumbs.map((c) => ({ id: c.nodeId, label: c.text, project: c.kind === "project" })),
  ]
  return (
    <View
      testID="tasks-bar"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 14,
        rowGap: 8,
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderBottomWidth: 1,
        borderBottomColor: td.borderStrong,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 1, minWidth: 0, flexWrap: "wrap" }}>
        {canGoBack ? <IconBtn icon="arrow-left" label={t("tasks.back")} color={td.text2} onPress={onBack} /> : null}
        <View
          testID="tasks-crumbs"
          accessibilityLabel={t("tasks.crumbs")}
          {...({ role: "navigation" } as Record<string, unknown>)}
          style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", minWidth: 0, flexShrink: 1 }}
        >
          {items.map((it, i) => {
            const here = i === items.length - 1
            return (
              <React.Fragment key={it.id ?? "__ws"}>
                {i > 0 ? (
                  <Tx s={14} lh={20} c={td.text3} style={{ paddingHorizontal: 2 }}>
                    ›
                  </Tx>
                ) : null}
                <Pressable
                  accessibilityRole="link"
                  accessibilityState={{ selected: here }}
                  testID={`tasks-crumb-${it.id ?? "workspace"}`}
                  onPress={() => onScope(it.id)}
                  style={({ hovered }: any) => [
                    { paddingVertical: 2, paddingHorizontal: 5, borderRadius: 6, backgroundColor: hovered ? td.wash2 : "transparent", minWidth: 0, flexShrink: 1 },
                    web({ cursor: "pointer" }) as ViewStyle,
                  ]}
                >
                  {({ hovered }: any) => (
                    <Tx s={14} lh={20} c={here || hovered ? td.text : td.text3} lines={1}>
                      {it.project ? `◆ ${it.label}` : it.label}
                    </Tx>
                  )}
                </Pressable>
              </React.Fragment>
            )
          })}
        </View>
      </View>
      {views.length > 0 && view ? (
        <View testID="tasks-views" style={{ marginLeft: "auto" }}>
          <PTabs sm value={view} onChange={onView} items={views.map((v) => ({ key: v, label: t(`tasks.view.${v}`) }))} />
        </View>
      ) : null}
    </View>
  )
}
