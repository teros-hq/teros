/**
 * The Tasks window (TASKW): one window that shows a scope — the workspace, a
 * project or a section — through a view. The scope is the breadcrumb at the
 * top left, the view the pill switcher at the top right; changing either
 * stays in this window, which keeps its own history (Back). Approved mock:
 * https://claude.ai/artifact/PFRN4CBiURNUTC5VxEJTAu (version 1).
 *
 * Data: data/todoStore.ts (shared with every other task surface, live
 * through todo_node_changed). Pieces: scope/ (model, bar, views), tree/,
 * day/, ../BoardWindow (kanban, Mission).
 */
import { FullscreenLoader } from "../../components/ui"
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { View, type LayoutChangeEvent } from "react-native"
import { useNavbarStore } from "../../store/navbarStore"
import { useTilingStore } from "../../store/tilingStore"
import { useWindowTabMeta } from "../../store/windowTabMetaStore"
import { publishScopeName } from "./scope/scopeNames"
import { loadTree, subscribeApp, useAppSlice } from "./data/todoStore"
import { useTodoApp } from "./data/useTodoApp"
import { KanbanView } from "../BoardWindow/KanbanView"
import { ForYouView } from "./scope/ForYouView"
import { ProjectsView } from "./scope/ProjectsView"
import { SummaryView } from "./scope/SummaryView"
import { TreeView } from "./tree/TreeView"
import type { TodoWindowProps } from "./definition"
import { Btn, EmptyBlock } from "./ui/kit"
import { installTodoFx } from "./ui/todoFx"
import { useTd } from "./ui/tokens"
import { ErrorToast } from "./ui/ErrorToast"
import { openConversation } from "./autoplay/Conversation"
import { PANEL_FULL_BELOW, PANEL_WIDTH, TaskPanel } from "./scope/TaskPanel"
import { TasksBar } from "./scope/TasksBar"
import { CompleteBtn } from "./scope/TaskLine"
import { canComplete } from "./scope/taskGestures"
import { TaskQuestion, useTaskGestures } from "./scope/TaskQuestion"
import { TodayView } from "./scope/TodayView"
import {
  goBack,
  goTo,
  rememberView,
  resolveView,
  SCOPE_VIEWS,
  scopeCrumbs,
  scopeKind,
  scopeOf,
  type TasksHistory,
  type TasksView,
} from "./scope/scopeModel"

interface Props extends TodoWindowProps {
  windowId?: string
}

/**
 * Per-window history. The tiling shell may re-mount a window's content (a
 * split, a move between panes); the history survives through this map.
 */
const histories = new Map<string, TasksHistory>()
/** Per-window task panel, for the same reason. */
const panels = new Map<string, string | null>()

/**
 * @spec TASKW-REQ-1
 * @spec TASKW-REQ-2
 * @spec TASKW-REQ-3
 * @spec TASKW-REQ-10
 */
export function TodoWindowContent({ windowId, workspaceId: propWs, appId: propApp, scopeId: propScope, view: propView, nav }: Props) {
  installTodoFx()
  const td = useTd()
  const { t } = useTranslation()
  const app = useTodoApp({ workspaceId: propWs, appId: propApp })
  const appId = app.status === "ready" ? app.appId : null
  const [width, setWidth] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const phone = useTilingStore((s) => s.compactShell)
  const workspaceName = useNavbarStore((s) => s.workspaces.find((w) => w.workspaceId === app.workspaceId)?.name) ?? t("tasks.workspace")

  const [history, setHistory] = useState<TasksHistory>(
    () => (windowId && histories.get(windowId)) || { place: { scopeId: propScope ?? null, view: propView }, back: [] },
  )
  useEffect(() => {
    if (windowId) histories.set(windowId, history)
  }, [windowId, history])

  useEffect(() => {
    if (!appId) return
    return subscribeApp(appId)
  }, [appId])

  const index = useAppSlice(appId, (s) => s.index)
  const status = useAppSlice(appId, (s) => s.treeStatus)

  // A saved window of the former tree focus may name a task: its scope is the nearest container.
  const rawScope = history.place.scopeId
  const scopeId = rawScope !== null && status === "ready" ? scopeOf(index, rawScope) : rawScope
  const kind = status === "ready" ? scopeKind(index, scopeId) : null
  const view: TasksView | null = kind ? resolveView(kind, scopeId, history.place.view) : null
  const crumbs = useMemo(() => scopeCrumbs(index, scopeId), [index, scopeId])

  // The resolved place becomes the window's place; a project or a section
  // remembers its view on this device.
  useEffect(() => {
    if (!view || !kind) return
    if (scopeId !== history.place.scopeId || view !== history.place.view)
      setHistory((h) => ({ ...h, place: { scopeId, view } }))
    if (kind !== "workspace" && scopeId) rememberView(scopeId, view)
  }, [scopeId, view, kind]) // eslint-disable-line react-hooks/exhaustive-deps

  // The window's props hold its place at every moment, before the tree has
  // loaded too: a reload, a desktop restore, a saved layout or an anchor shows it.
  // @spec TASKW-REQ-14
  useEffect(() => {
    if (windowId)
      useTilingStore.getState().updateWindowProps(windowId, { scopeId: history.place.scopeId ?? undefined, view: history.place.view })
  }, [windowId, history.place])

  const go = useCallback((to: string | null, v?: TasksView) => setHistory((h) => goTo(h, to, v)), [])
  const back = useCallback(() => setHistory(goBack), [])

  // A way in (navbar, Home, a chat link) asks this window to show a scope. The
  // request is applied once — also when it reached a hibernated tab — and
  // cleared, so a remount or a reload never replays it.
  // @spec TASKW-REQ-14
  const seenNav = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!nav || nav.n === seenNav.current) return
    seenNav.current = nav.n
    if (windowId) useTilingStore.getState().updateWindowProps(windowId, { nav: undefined })
    go(nav.scopeId, nav.view)
  }, [nav, go, windowId])

  // The tab is titled with the scope's name, live (a rename follows); the
  // workspace's is the window's own ("Tasks"). @spec TASKW-REQ-14
  const scopeTitle = kind && kind !== "workspace" && scopeId ? (index.byId.get(scopeId)?.text ?? null) : null
  useEffect(() => {
    if (scopeId && scopeTitle) publishScopeName(scopeId, scopeTitle)
  }, [scopeId, scopeTitle])
  useWindowTabMeta(windowId, scopeTitle ? { title: scopeTitle } : null)

  const onLayout = useCallback((e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width), [])
  const onError = useCallback((m: string) => setError(m), [])

  // The task panel (TASKW-REQ-10): what any view opens; pinning opens the task as its own tab.
  const [selected, setSelected] = useState<string | null>(() => (windowId && panels.get(windowId)) || null)
  useEffect(() => {
    if (windowId) panels.set(windowId, selected)
  }, [windowId, selected])
  const pinTask = useCallback(
    (id: string) => {
      useTilingStore
        .getState()
        .openWindow("todo-node", { workspaceId: app.workspaceId ?? undefined, appId: appId ?? undefined, nodeId: id }, { preview: true, pin: true, sourceWindowId: windowId })
    },
    [app.workspaceId, appId, windowId],
  )
  const openTask = useCallback(
    (id: string, pin = false) => {
      if (pin) {
        setSelected(null)
        pinTask(id)
      } else setSelected(id)
    },
    [pinTask],
  )
  const openChat = useCallback((channelId: string) => openConversation(channelId, windowId), [windowId])
  // One gesture, one effect (TASKW-REQ-16): every view moves tasks through the same hook.
  const gestures = useTaskGestures(appId, onError)
  const complete = useCallback((id: string) => gestures.move(id, "done"), [gestures.move]) // eslint-disable-line react-hooks/exhaustive-deps
  // A panel whose node left the tree (deleted) closes.
  const panelId = selected && status === "ready" && index.byId.has(selected) ? selected : null
  const panelFull = phone || (width > 0 && width < PANEL_FULL_BELOW)
  const viewWidth = panelId && !panelFull && width > 0 ? width - PANEL_WIDTH : width

  let body: React.ReactNode
  if (app.status === "noWorkspace") body = <EmptyBlock title={t("todo.noWorkspace")} />
  else if (app.status === "notInstalled") body = <EmptyBlock title={t("todo.notInstalled")} body={t("todo.notInstalledHint")} />
  else if (app.status === "error" || (appId && status === "error"))
    body = (
      <EmptyBlock title={t("todo.loadError")}>
        <Btn sm tone="out" icon="arrow-clockwise" onPress={() => appId && loadTree(appId)}>
          {t("todo.retry")}
        </Btn>
      </EmptyBlock>
    )
  else if (!appId || status === "loading") body = <FullscreenLoader />
  else if (!kind || !view) body = <EmptyBlock title={t("todo.empty.missingTitle")} body={t("todo.empty.missingBody")} />
  else if (view === "forYou")
    body = (
      <ForYouView
        appId={appId}
        workspaceId={app.workspaceId}
        selectedId={panelId}
        onOpenTask={openTask}
        rowEnd={(n) => (canComplete(n) ? <CompleteBtn title={n.text} onPress={() => complete(n.nodeId)} /> : null)}
      />
    )
  else if (view === "today")
    body = <TodayView appId={appId} workspaceId={app.workspaceId} windowId={windowId} phone={phone} width={viewWidth} onError={onError} onOpenTask={openTask} />
  else if (view === "projects") body = <ProjectsView appId={appId} onOpenProject={(id) => go(id)} onError={onError} />
  else if (view === "board" && scopeId)
    body = <KanbanView appId={appId} workspaceId={app.workspaceId} scopeId={scopeId} windowId={windowId} onError={onError} onOpenTask={openTask} onMove={gestures.move} />
  else if (view === "summary" && scopeId)
    body = <SummaryView appId={appId} workspaceId={app.workspaceId} projectId={scopeId} onOpenTask={openTask} onOpenConversation={openChat} onError={onError} />
  else
    body = (
      <TreeView
        appId={appId}
        workspaceId={app.workspaceId}
        windowId={windowId}
        rootId={scopeId}
        phone={phone}
        narrow={viewWidth > 0 && viewWidth < 340}
        onError={onError}
        onOpenNode={openTask}
        onOpenScope={(id) => go(id)}
        onComplete={complete}
      />
    )

  return (
    <View testID="tasks-window" style={{ flex: 1, minHeight: 0, backgroundColor: td.sheet }} onLayout={onLayout}>
      <TasksBar
        workspaceName={workspaceName}
        crumbs={crumbs}
        views={kind ? SCOPE_VIEWS[kind] : []}
        view={view}
        canGoBack={history.back.length > 0}
        onBack={back}
        onScope={(id) => go(id)}
        onView={(v) => go(scopeId, v)}
      />
      <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
        <View testID={view ? `tasks-view-${view}` : undefined} style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
          {gestures.question && appId ? (
            <TaskQuestion appId={appId} question={gestures.question} onAnswer={gestures.answer} onCancel={gestures.cancel} onError={onError} />
          ) : null}
          {body}
        </View>
        {panelId && appId && !panelFull ? (
          <TaskPanel
            appId={appId}
            workspaceId={app.workspaceId}
            windowId={windowId}
            nodeId={panelId}
            full={false}
            viewLabel={view ? t(`tasks.view.${view}`) : ""}
            onNavigate={setSelected}
            onClose={() => setSelected(null)}
            onPin={(id) => openTask(id, true)}
            onOpenProject={(id) => go(id)}
          />
        ) : null}
      </View>
      {panelId && appId && panelFull ? (
        <TaskPanel
          appId={appId}
          workspaceId={app.workspaceId}
          windowId={windowId}
          nodeId={panelId}
          full
          viewLabel={view ? t(`tasks.view.${view}`) : ""}
          onNavigate={setSelected}
          onClose={() => setSelected(null)}
          onPin={(id) => openTask(id, true)}
          onOpenProject={(id) => go(id)}
        />
      ) : null}
      {error ? <ErrorToast message={t("todo.error", { message: error })} onClose={() => setError(null)} /> : null}
    </View>
  )
}
