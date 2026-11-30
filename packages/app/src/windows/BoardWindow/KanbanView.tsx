/**
 * The kanban view of the Tasks tree: the tasks of a scope — a project or a
 * group (section) — as one column per state (UTTV-REQ-1, TASKW-REQ-8). It
 * reads the shared To Do store (TodoWindow/data/todoStore), so it shows what
 * the tree view shows and follows every change live.
 *
 * Dropping a card on another column is the Tasks window's one move
 * (TASKW-REQ-16, UTTV-REQ-2, UTTV-REQ-6): the host decides and asks through
 * scope/taskGestures.ts, as the tree, For you and the task panel do.
 * Creating from a column is offered only in Planning and Pending, in that
 * column's state (TASKW-REQ-8). A card opens the host's task panel.
 */
import React, { useCallback, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Platform, Pressable, ScrollView, View } from "react-native"
import { Check, ChipBtn, Field, IconBtn, Ph, T } from "../../components/ui/ds"
import { useColors } from "../../components/mca/primitives/useColors"
import { openConversation } from "../TodoWindow/autoplay/Conversation"
import { mutate, useAppSlice } from "../TodoWindow/data/todoStore"
import { usePeople } from "../TodoWindow/data/usePeople"
import type { NodeState } from "../TodoWindow/model/types"
import { createWrite } from "../TodoWindow/scope/taskGestures"
import { unresolvedBlockers } from "../TodoWindow/ui/DepLock"
import { installTodoFx } from "../TodoWindow/ui/todoFx"
import type { DependencyHighlight } from "./board-utils"
import { KanbanColumn } from "./KanbanColumn"
import { filterCards, kanbanColumns, kanbanTags, type KanbanColumnData, type KanbanState } from "./kanbanModel"

interface KanbanViewProps {
  /** The workspace's todo-list app. */
  appId: string
  workspaceId?: string | null
  /** The node whose tasks are shown: a project or a group (TASKW-REQ-2: no Board of the workspace). */
  scopeId: string
  windowId?: string
  /** A change that could not be made, already worded for the person. */
  onError: (message: string) => void
  /** What choosing a card does: the Tasks window opens its panel (TASKW-REQ-10). */
  onOpenTask: (nodeId: string) => void
  /** Dropping a card on a column: the Tasks window's move (TASKW-REQ-16). */
  onMove: (nodeId: string, to: NodeState) => void
}

/** The columns that offer "+": a new task waits in Planning or Pending. @spec TASKW-REQ-8 */
export const ADD_STATES: readonly KanbanState[] = ["planning", "pending"]

const NO_HIGHLIGHTS = new Map<string, DependencyHighlight>()

/** Which cards a hovered task holds back: fully (it is their last blocker) or among others. */
function highlightsOf(hoveredId: string, columns: KanbanColumnData[]): Map<string, DependencyHighlight> {
  let out: Map<string, DependencyHighlight> | null = null
  for (const col of columns) {
    for (const { node } of col.cards) {
      if (node.nodeId === hoveredId || !node.dependencies?.includes(hoveredId)) continue
      const others = unresolvedBlockers(node).filter((b) => b.nodeId !== hoveredId)
      out ??= new Map()
      out.set(node.nodeId, others.length === 0 ? "will-unblock" : "still-blocked")
    }
  }
  return out ?? NO_HIGHLIGHTS
}

/**
 * @spec UTTV-REQ-1
 * @spec UTTV-REQ-2
 * @spec TASKW-REQ-8
 */
export function KanbanView({ appId, workspaceId, scopeId, windowId, onError, onOpenTask, onMove }: KanbanViewProps) {
  installTodoFx()
  const { t } = useTranslation()
  const c = useColors()
  const index = useAppSlice(appId, (s) => s.index)
  const lastOpened = useAppSlice(appId, (s) => s.lastOpened)
  const { find } = usePeople(workspaceId)

  const [activeTags, setActiveTags] = useState<Set<string>>(new Set())
  const [showTagMenu, setShowTagMenu] = useState(false)
  const [tagSearch, setTagSearch] = useState("")
  const [search, setSearch] = useState("")
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [addingTo, setAddingTo] = useState<KanbanState | null>(null)
  const [newTitle, setNewTitle] = useState("")
  const [creating, setCreating] = useState(false)

  const columns = useMemo(() => kanbanColumns(index, scopeId), [index, scopeId])
  const allTags = useMemo(() => kanbanTags(columns), [columns])
  const shown = useMemo(
    () => columns.map((col) => ({ state: col.state, total: col.cards.length, cards: filterCards(col.cards, activeTags, search) })),
    [columns, activeTags, search],
  )
  const highlights = useMemo(() => (hoveredId ? highlightsOf(hoveredId, columns) : NO_HIGHLIGHTS), [hoveredId, columns])
  const blockedCount = columns.find((col) => col.state === "blocked")?.cards.length ?? 0
  const hasFilters = activeTags.size > 0 || !!search
  const visibleTags = useMemo(() => {
    const q = tagSearch.trim().toLowerCase()
    return q ? allTags.filter((tag) => tag.includes(q)) : allTags
  }, [allTags, tagSearch])

  const fail = useCallback((err: unknown) => onError(err instanceof Error ? err.message : String(err)), [onError])

  const openChat = useCallback((channelId: string) => openConversation(channelId, windowId), [windowId])

  const cancelAdd = useCallback(() => {
    setAddingTo(null)
    setNewTitle("")
  }, [])
  /** @spec TASKW-REQ-8 Created in the column's state (Planning or Pending), inside the scope. */
  const submitAdd = useCallback(
    async (state: KanbanState) => {
      const text = newTitle.trim()
      if (!text || creating || (state !== "planning" && state !== "pending")) return
      setCreating(true)
      try {
        const w = createWrite(scopeId, text, state)
        await mutate(appId, w.tool, w.input)
        setNewTitle("")
        setAddingTo(null)
      } catch (err) {
        fail(err)
      } finally {
        setCreating(false)
      }
    },
    [appId, scopeId, newTitle, creating, fail],
  )

  const toggleTag = (tag: string) =>
    setActiveTags((prev) => {
      const next = new Set(prev)
      if (next.has(tag)) next.delete(tag)
      else next.add(tag)
      return next
    })

  return (
    <View style={{ flex: 1 }} testID="kanban-view">
      {/* Hint line + filters */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 24,
          paddingTop: 12,
          paddingBottom: 10,
          flexWrap: "wrap",
          zIndex: 20,
        }}
      >
        <T step="12" tone="text3" style={{ flex: 1, minWidth: 200 }}>
          {t("board.kanbanHint")}
        </T>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {allTags.length > 0 && (
            <View style={{ position: "relative" }}>
              <ChipBtn
                icon="funnel"
                on={activeTags.size > 0 || showTagMenu}
                count={activeTags.size > 0 ? activeTags.size : undefined}
                onPress={() => {
                  setTagSearch("")
                  setShowTagMenu((v) => !v)
                }}
                testID="board-tag-filter"
              >
                {t("board.tags")}
              </ChipBtn>
              {showTagMenu ? (
                <View
                  style={[
                    {
                      position: "absolute",
                      top: 34,
                      right: 0,
                      zIndex: 9999,
                      backgroundColor: c.bgStep,
                      borderRadius: 12,
                      minWidth: 240,
                      maxHeight: 360,
                      overflow: "hidden",
                    },
                    Platform.OS === "web" ? ({ boxShadow: c.elevRaised } as any) : { elevation: 20 },
                  ]}
                >
                  <View style={{ padding: 8, borderBottomWidth: 1, borderBottomColor: c.border }}>
                    <Field
                      icon="magnifying-glass"
                      value={tagSearch}
                      onChangeText={setTagSearch}
                      placeholder={t("board.searchTags")}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoFocus
                      right={
                        tagSearch.length > 0 ? (
                          <IconBtn icon="x" sm plain onPress={() => setTagSearch("")} style={{ marginRight: -8 }} />
                        ) : undefined
                      }
                    />
                  </View>
                  <ScrollView style={{ maxHeight: 280 }}>
                    <View style={{ padding: 6, gap: 2 }}>
                      {visibleTags.length === 0 ? (
                        <View style={{ paddingHorizontal: 12, paddingVertical: 14, alignItems: "center" }}>
                          <T step="sm" tone="text3">
                            {t("board.noMatchingTags")}
                          </T>
                        </View>
                      ) : (
                        visibleTags.map((tag) => {
                          const isActive = activeTags.has(tag)
                          return (
                            <Pressable
                              key={tag}
                              onPress={() => toggleTag(tag)}
                              testID={`board-tag-${tag}`}
                              style={[
                                {
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 10,
                                  paddingHorizontal: 10,
                                  paddingVertical: 8,
                                  borderRadius: 8,
                                  backgroundColor: isActive ? c.navActive : "transparent",
                                },
                                Platform.OS === "web" ? ({ cursor: "pointer" } as any) : null,
                              ]}
                            >
                              <Check on={isActive} />
                              <T step="sm" color={isActive ? c.accent : c.text} style={{ flex: 1 }}>
                                {tag}
                              </T>
                            </Pressable>
                          )
                        })
                      )}
                    </View>
                  </ScrollView>
                </View>
              ) : null}
            </View>
          )}
          <Field
            icon="magnifying-glass"
            value={search}
            onChangeText={setSearch}
            placeholder={t("board.searchPlaceholder")}
            containerStyle={{ width: 190, height: 28, borderRadius: 100, paddingHorizontal: 12 }}
            style={{ height: 26, fontSize: 12 }}
            testID="board-search-input"
            right={
              search ? <IconBtn icon="x" sm plain onPress={() => setSearch("")} style={{ marginRight: -8 }} /> : undefined
            }
          />
          {hasFilters && (
            <IconBtn
              icon="x"
              sm
              plain
              danger
              title={t("common.clear", { defaultValue: "Clear" })}
              onPress={() => {
                setActiveTags(new Set())
                setSearch("")
              }}
            />
          )}
        </View>
      </View>

      {/* Blocked tasks notification */}
      {blockedCount > 0 ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 24, paddingBottom: 10 }}>
          <Ph name="warning" size={13} color={c.tint.r.tx} />
          <T step="12" color={c.tint.r.tx}>
            {t("board.blockedTaskCount", { count: blockedCount })}
          </T>
        </View>
      ) : null}

      {/* Board columns */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingLeft: 24,
          paddingRight: 24,
          paddingTop: 6,
          paddingBottom: 32,
          alignItems: "stretch",
        }}
        {...(Platform.OS === "web" ? ({ className: "chat-scroll" } as any) : {})}
      >
        <View style={{ flexDirection: "row", gap: 12, alignItems: "flex-start", minHeight: "100%" }}>
          {shown.map((col) => (
            <KanbanColumn
              key={col.state}
              state={col.state}
              cards={col.cards}
              totalCount={col.total}
              selectedTaskId={lastOpened}
              canAdd={ADD_STATES.includes(col.state)}
              isAdding={addingTo === col.state}
              newTaskTitle={addingTo === col.state ? newTitle : ""}
              isCreatingTask={creating}
              dependencyHighlights={highlights}
              findPerson={find}
              onSelectTask={onOpenTask}
              onAddTask={setAddingTo}
              onCancelAdd={cancelAdd}
              onChangeNewTitle={setNewTitle}
              onSubmitNewTask={submitAdd}
              onDropTask={onMove}
              onOpenConversation={openChat}
              onTaskHover={setHoveredId}
            />
          ))}
        </View>
      </ScrollView>

      {/* Backdrop that closes the tag menu */}
      {showTagMenu ? (
        <Pressable
          onPress={() => setShowTagMenu(false)}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 10 }}
        />
      ) : null}
    </View>
  )
}
