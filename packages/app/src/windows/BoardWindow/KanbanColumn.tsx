// ============================================================================
// KANBAN COLUMN — the `.colk` of the OS prototype (design-testing, Oct 2026)
//
// A washed, rounded (16) container 280 wide: header = colour dot + mono caps
// name + count; cards stacked with 10px gap; a ghost "+ Añadir tarea" row at
// the bottom. While a card is dragged over it the column takes the violet
// gradient wash and lifts 2px (`.colk.drop`).
//
// A column is one task state of the Tasks tree (UTTV-REQ-1); its cards are in
// tree order, so a drop names the column only — there is no position to drop
// at (UTTV-REQ-2).
// ============================================================================

import React, { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Platform, Pressable, ScrollView, View } from "react-native"
import { Btn, Dot, Field, Ph, T } from "../../components/ui/ds"
import { useColors } from "../../components/mca/primitives/useColors"
import type { Person } from "../TodoWindow/data/usePeople"
import type { Assignee } from "../TodoWindow/model/types"
import { type DependencyHighlight, getColumnColor } from "./board-utils"
import type { KanbanCard, KanbanState } from "./kanbanModel"
import { TaskCard } from "./TaskCard"

export const KANBAN_COLUMN_WIDTH = 280

/** The colour slot of each state: the prototype's column tints (grey · mint · amber · red · violet · green). */
const STATE_TINT: Record<KanbanState, string> = {
  planning: "backlog",
  pending: "todo",
  working: "in_progress",
  blocked: "blocked",
  review: "review",
  done: "done",
}

/** @spec UTTV-REQ-1 */
export const kanbanStateColor = (state: KanbanState): string => getColumnColor(STATE_TINT[state])

interface KanbanColumnProps {
  state: KanbanState
  /** The cards shown (after the filters), in tree order. */
  cards: KanbanCard[]
  /** The cards of the state before the filters. */
  totalCount: number
  selectedTaskId: string | null
  /** Whether "+ Add task" is offered here (a task cannot be created blocked). */
  canAdd: boolean
  isAdding: boolean
  newTaskTitle: string
  isCreatingTask: boolean
  /** Map of nodeId → DependencyHighlight for the currently hovered task */
  dependencyHighlights: Map<string, DependencyHighlight>
  findPerson: (a: Assignee | null | undefined) => Person | undefined
  onSelectTask: (nodeId: string) => void
  onAddTask: (state: KanbanState) => void
  onCancelAdd: () => void
  onChangeNewTitle: (text: string) => void
  onSubmitNewTask: (state: KanbanState) => void
  /** A card was dropped on this column. */
  onDropTask: (nodeId: string, state: KanbanState) => void
  onOpenConversation: (channelId: string) => void
  onTaskHover: (nodeId: string | null) => void
}

/** @spec UTTV-REQ-1 */
export const KanbanColumn = React.memo(function KanbanColumn({
  state,
  cards,
  totalCount,
  selectedTaskId,
  canAdd,
  isAdding,
  newTaskTitle,
  isCreatingTask,
  dependencyHighlights,
  findPerson,
  onSelectTask,
  onAddTask,
  onCancelAdd,
  onChangeNewTitle,
  onSubmitNewTask,
  onDropTask,
  onOpenConversation,
  onTaskHover,
}: KanbanColumnProps) {
  const { t } = useTranslation()
  const c = useColors()
  const color = kanbanStateColor(state)
  const hiddenCount = totalCount - cards.length
  const [dragOver, setDragOver] = useState(false)
  const [addHover, setAddHover] = useState(false)
  const columnRef = useRef<any>(null)
  const onDropTaskRef = useRef(onDropTask)
  onDropTaskRef.current = onDropTask

  // Attach native drop target events (RNW doesn't forward drag events)
  useEffect(() => {
    const el = columnRef.current as HTMLElement | null
    if (!el || typeof el.addEventListener !== "function") return
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move"
      setDragOver(true)
    }
    const handleDragLeave = (e: DragEvent) => {
      if (!el.contains(e.relatedTarget as Node)) setDragOver(false)
    }
    const handleDrop = (e: DragEvent) => {
      e.preventDefault()
      setDragOver(false)
      const nodeId = e.dataTransfer?.getData("text/plain")
      if (nodeId) onDropTaskRef.current(nodeId, state)
    }
    el.addEventListener("dragover", handleDragOver)
    el.addEventListener("dragleave", handleDragLeave)
    el.addEventListener("drop", handleDrop)
    return () => {
      el.removeEventListener("dragover", handleDragOver)
      el.removeEventListener("dragleave", handleDragLeave)
      el.removeEventListener("drop", handleDrop)
    }
  }, [state])

  return (
    <View
      ref={columnRef}
      testID={`board-column-${state}`}
      style={[
        {
          width: KANBAN_COLUMN_WIDTH,
          flexShrink: 0,
          borderRadius: 16,
          backgroundColor: dragOver ? c.navActive : c.wash,
          padding: 12,
          gap: 10,
          minHeight: 240,
          maxHeight: "100%",
        },
        Platform.OS === "web"
          ? ({
              transition:
                "background 0.25s, box-shadow 0.25s, transform 0.3s cubic-bezier(.16,1,.3,1)",
              ...(dragOver
                ? {
                    backgroundImage:
                      "linear-gradient(rgba(111,39,255,0.02) 0%, rgba(111,39,255,0.07) 45%, rgba(111,39,255,0.16) 100%)",
                    boxShadow: "inset 0 0 24px rgba(111,39,255,0.10)",
                    transform: "translateY(-2px)",
                  }
                : {}),
            } as any)
          : null,
      ]}
    >
      {/* Column header — dot + mono caps name + count */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 4,
          paddingTop: 4,
          paddingBottom: 2,
        }}
      >
        <Dot color={color} size={8} />
        <T step="codenote" color={color} ellipsis style={{ flexShrink: 1 }}>
          {t(`todo.state.${state}`)}
        </T>
        <View style={{ flex: 1 }} />
        <T step="codenote" tone="text3" testID={`board-column-count-${state}`}>
          {String(cards.length)}
        </T>
      </View>

      {/* Tasks list */}
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} showsVerticalScrollIndicator={false}>
        <View style={{ gap: 10 }}>
          {cards.map((card) => (
            <TaskCard
              key={card.node.nodeId}
              card={card}
              isSelected={card.node.nodeId === selectedTaskId}
              dependencyHighlight={dependencyHighlights.get(card.node.nodeId) ?? null}
              assignee={findPerson(card.node.assignee)}
              onSelect={onSelectTask}
              onOpenConversation={onOpenConversation}
              onHover={onTaskHover}
            />
          ))}

          {/* Inline add task — a step card with the field + pills */}
          {isAdding && (
            <View
              style={[
                { borderRadius: 16, backgroundColor: c.bgStep, padding: 12, gap: 10 },
                Platform.OS === "web" ? ({ boxShadow: c.liftSm } as any) : null,
              ]}
            >
              <Field
                value={newTaskTitle}
                onChangeText={onChangeNewTitle}
                placeholder={t("board.taskTitlePlaceholder")}
                autoFocus
                onSubmitEditing={() => onSubmitNewTask(state)}
                testID={`board-new-task-input-${state}`}
              />
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Btn
                  variant="primary"
                  size="sm"
                  onPress={() => onSubmitNewTask(state)}
                  disabled={isCreatingTask}
                  loading={isCreatingTask}
                >
                  {t("board.createTask")}
                </Btn>
                <Btn variant="ghost" size="sm" onPress={onCancelAdd}>
                  {t("common.cancel", { defaultValue: "Cancel" })}
                </Btn>
              </View>
            </View>
          )}

          {/* Hidden tasks indicator */}
          {hiddenCount > 0 && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
                paddingVertical: 6,
              }}
            >
              <Ph name="eye-slash" size={12} color={c.text3} />
              <T step="12" tone="text3">
                {t("board.hiddenTasksByFilters", { count: hiddenCount })}
              </T>
            </View>
          )}
        </View>
      </ScrollView>

      {/* Ghost "+ Añadir tarea" row */}
      {canAdd && !isAdding && (
        <Pressable
          onPress={() => onAddTask(state)}
          accessibilityRole="button"
          testID={`board-add-task-${state}`}
          {...(Platform.OS === "web"
            ? { onHoverIn: () => setAddHover(true), onHoverOut: () => setAddHover(false) }
            : {})}
          style={[
            {
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingVertical: 8,
              paddingHorizontal: 10,
              borderRadius: 10,
              backgroundColor: addHover ? c.wash2 : "transparent",
            },
            Platform.OS === "web"
              ? ({ cursor: "pointer", transition: "background 0.2s" } as any)
              : null,
          ]}
        >
          <Ph name="plus" size={14} color={addHover ? c.accent : c.text2} />
          <T step="sm" color={addHover ? c.accent : c.text2}>
            {t("board.addTask", { defaultValue: "Add task" })}
          </T>
        </Pressable>
      )}
    </View>
  )
})
