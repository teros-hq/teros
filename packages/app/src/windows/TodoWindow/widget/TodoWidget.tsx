/**
 * TodoWidget — the rail widget of a pinned Tasks window (NAV-REQ-20). Two
 * faces, chosen by the view the pin captured: Today is today's plan (open,
 * overdue, done, the first tasks); any other view is the state mix of the
 * whole tree or of the scope the tab showed when it was pinned (TASKW). The
 * workspace's Projects view shows the projects instead (NAV-REQ-22).
 *
 * @spec NAV-REQ-20, NAV-REQ-22
 */
import { useEffect, useMemo } from "react"
import { Text, View } from "react-native"
import { useTranslation } from "react-i18next"
import type { WindowWidgetProps } from "../../../services/windowRegistry"
import { liveProjects, ProjectRows } from "../../../components/navbar/sectionRows"
import { useProjects } from "../data/useProjects"
import { useColors } from "../../../components/mca/primitives/useColors"
import { FONT_MONO, FONT_SANS } from "../../../components/mca/primitives/fonts"
import { subscribeApp, useAppSlice, watchDay } from "../data/todoStore"
import { useTodoApp } from "../data/useTodoApp"
import { todayIso } from "../model/days"
import type { NodeState } from "../model/types"
import { useTd } from "../ui/tokens"
import type { TodoWindowProps } from "../definition"
import { daySummary, STATE_BAR, treeSummary } from "./summary"

const Dim = ({ children, testID }: { children: React.ReactNode; testID?: string }) => {
  const c = useColors()
  return (
    <Text testID={testID} style={{ fontFamily: FONT_SANS, fontSize: 11.5, color: c.text3 }} numberOfLines={1}>
      {children}
    </Text>
  )
}

/**
 * A window on the workspace's Projects view shows the projects as navbar v1's
 * Projects section does (NAV-REQ-22); any other window its tasks summary.
 * @spec NAV-REQ-20, NAV-REQ-22
 */
export function TodoWidget(p: WindowWidgetProps<TodoWindowProps>) {
  if (p.props.view === "projects" && !p.props.scopeId) {
    return <ProjectsFace workspaceId={p.props.workspaceId ?? p.workspaceId} />
  }
  return <SummaryWidget {...p} />
}

/** @spec NAV-REQ-22 */
function ProjectsFace({ workspaceId }: { workspaceId: string | null | undefined }) {
  const { projects: treeProjects } = useProjects(workspaceId)
  const projects = useMemo(() => liveProjects(treeProjects), [treeProjects])
  return (
    <View testID="widget-todo-projects">
      <ProjectRows workspaceId={workspaceId} projects={projects} />
    </View>
  )
}

/** @spec NAV-REQ-20 */
function SummaryWidget({ props, workspaceId }: WindowWidgetProps<TodoWindowProps>) {
  const { t } = useTranslation()
  const app = useTodoApp({ workspaceId: props.workspaceId ?? workspaceId ?? undefined, appId: props.appId })
  const appId = app.status === "ready" ? app.appId : null
  useEffect(() => (appId ? subscribeApp(appId) : undefined), [appId])

  if (app.status === "resolving") return <Dim>…</Dim>
  if (!appId) return <Dim testID="widget-todo-unavailable">{t("nav.widgetUnavailable")}</Dim>
  return props.view === "today" ? <DayFace appId={appId} /> : <TreeFace appId={appId} focusId={props.scopeId} />
}

function StateDot({ state, size = 7 }: { state: NodeState; size?: number }) {
  const td = useTd()
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: td.st[state] }} testID={`state-dot-${state}`} />
}

function TreeFace({ appId, focusId }: { appId: string; focusId?: string | null }) {
  const { t } = useTranslation()
  const c = useColors()
  const td = useTd()
  const nodes = useAppSlice(appId, (s) => s.nodes)
  const status = useAppSlice(appId, (s) => s.treeStatus)
  if (status === "error") return <Dim testID="widget-todo-unavailable">{t("nav.widgetUnavailable")}</Dim>
  if (status === "loading" && nodes.length === 0) return <Dim>…</Dim>
  const s = treeSummary(nodes, focusId)
  const chips = (["working", "review", "blocked"] as NodeState[]).filter((k) => s.counts[k] > 0)
  return (
    <View style={{ gap: 7 }} testID="widget-todo-tree">
      <Dim>{s.focusText ?? t("nav.widgetAllTasks")}</Dim>
      <View style={{ flexDirection: "row", height: 5, borderRadius: 3, overflow: "hidden", backgroundColor: c.wash2 }}>
        {STATE_BAR.filter((k) => s.counts[k] > 0).map((k) => (
          <View key={k} style={{ flex: s.counts[k], backgroundColor: td.st[k] }} />
        ))}
      </View>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 15, color: c.text }} testID="widget-todo-open">
          {s.open}
        </Text>
        <Dim>{t("nav.widgetOpenLabel")}</Dim>
        {chips.map((k) => (
          <View key={k} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <StateDot state={k} size={6} />
            <Text style={{ fontFamily: FONT_MONO, fontSize: 11, color: c.text2 }}>{s.counts[k]}</Text>
          </View>
        ))}
      </View>
    </View>
  )
}

/**
 * One task of the Today face: the dot of its own state, as the tree draws it,
 * and an "overdue" tag when it was planned for an earlier day.
 * @spec NAV-REQ-23
 */
export function DayTaskRow({ task }: { task: { nodeId: string; text: string; state: NodeState; overdue: boolean } }) {
  const { t } = useTranslation()
  const c = useColors()
  const td = useTd()
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }} testID={`widget-todo-task-${task.nodeId}`}>
      <StateDot state={task.state} />
      <Text style={{ fontFamily: FONT_SANS, fontSize: 12, color: c.text2, flexShrink: 1 }} numberOfLines={1}>
        {task.text}
      </Text>
      {task.overdue ? (
        <Text style={{ fontFamily: FONT_MONO, fontSize: 10, color: td.st.blocked }} testID={`widget-todo-overdue-${task.nodeId}`}>
          {t("todo.day.overdue")}
        </Text>
      ) : null}
    </View>
  )
}

function DayFace({ appId }: { appId: string }) {
  const { t } = useTranslation()
  const c = useColors()
  const td = useTd()
  const today = todayIso()
  const data = useAppSlice(appId, (s) => s.days[today])
  const status = useAppSlice(appId, (s) => s.treeStatus)
  useEffect(() => watchDay(appId, today, today), [appId, today])
  if (status === "error") return <Dim testID="widget-todo-unavailable">{t("nav.widgetUnavailable")}</Dim>
  if (!data) return <Dim>…</Dim>
  const s = daySummary(data)
  return (
    <View style={{ gap: 6 }} testID="widget-todo-day">
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 15, color: c.text }} testID="widget-todo-open">
          {s.open}
        </Text>
        <Dim>{t("nav.widgetToday")}</Dim>
        {s.overdue > 0 ? (
          <Text style={{ fontFamily: FONT_SANS, fontSize: 11, color: td.st.blocked }} testID="widget-todo-overdue">
            {t("nav.widgetOverdue", { n: s.overdue })}
          </Text>
        ) : null}
        {s.done > 0 ? <Dim>{t("nav.widgetDone", { n: s.done })}</Dim> : null}
      </View>
      {s.top.length === 0 ? (
        <Dim>{t("nav.widgetNoTasks")}</Dim>
      ) : (
        s.top.map((task) => <DayTaskRow key={task.nodeId} task={task} />)
      )}
      {s.open + s.overdue > s.top.length ? <Dim>{t("nav.widgetMore", { n: s.open + s.overdue - s.top.length })}</Dim> : null}
    </View>
  )
}
