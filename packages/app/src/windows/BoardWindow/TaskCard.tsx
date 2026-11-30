// ============================================================================
// TASK CARD — the `.tcard` of the OS prototype (design-testing, Oct 2026)
//
// A white/step card one step off the washed column, radius 16, padding 14:
//   row 0  the path from the scope to the task (only for nested tasks)
//   row 1  status glyph (by state) + title (sans 13)
//   row 2  #tag chips + agent-hours
//   row 3  dependency lock — a single red lock while a dependency is unresolved
//   row 4  assignee Avatar 20 + name · chat glyph
// The whole card is the drag handle (cursor grab, opacity .4 while dragging).
//
// The card draws a task of the Tasks tree (UTTV-REQ-1): what the tree does not
// carry (priority, creation age) is not drawn.
// ============================================================================

import React, { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Platform, Pressable, View } from "react-native"
import { AppSpinner } from "../../components/ui"
import { Avatar } from "../../components/Avatar"
import { Badge, Ph, T } from "../../components/ui/ds"
import { useColors } from "../../components/mca/primitives/useColors"
import { colors } from "../../components/mca/primitives/colors"
import { useTaskCardExtra } from "../../cloud/ChannelExtras"
import type { Person } from "../TodoWindow/data/usePeople"
import type { NodeState } from "../TodoWindow/model/types"
import { DepLock, isDependencyBlocked } from "../TodoWindow/ui/DepLock"
import type { DependencyHighlight } from "./board-utils"
import type { KanbanCard } from "./kanbanModel"

interface TaskCardProps {
  card: KanbanCard
  isSelected: boolean
  /**
   * Highlight state driven by hovering another task that this task depends on:
   *   - 'will-unblock'  → completing the hovered task fully unblocks this one (orange)
   *   - 'still-blocked' → this task would still be blocked by other deps (dark red)
   *   - null            → no highlight
   */
  dependencyHighlight?: DependencyHighlight
  /** The task's assignee (agent or person), resolved by the view. */
  assignee?: Person
  /** Stable callbacks (the card is memoized): they receive the task's node id. */
  onSelect: (nodeId: string) => void
  onOpenConversation: (channelId: string) => void
  /** The card under the mouse (null when it leaves). */
  onHover?: (nodeId: string | null) => void
}

/** The `.status-mark` glyph of a task, decided by its state. */
export function StatusMark({
  state,
  running,
  size = 18,
}: {
  state: NodeState | null
  running?: boolean
  size?: number
}) {
  const c = useColors()
  if (running) return <AppSpinner size="xs" variant="warning" />
  let name = "circle-dashed"
  let color = c.text3
  switch (state) {
    case "working":
      name = "circle-notch"
      color = colors.amber
      break
    case "blocked":
      name = "x-circle"
      color = colors.red
      break
    case "review":
      name = "circle"
      color = c.accent
      break
    case "done":
      name = "check-circle"
      color = colors.green
      break
    default:
      break
  }
  return <Ph name={name} size={size} color={color} />
}

// Dependency highlight style config (hover of a dependency)
const DEPENDENCY_HIGHLIGHT_CONFIG: Record<
  NonNullable<DependencyHighlight>,
  { tone: "a" | "r"; color: string; labelKey: string }
> = {
  "will-unblock": { tone: "a", color: colors.orange, labelKey: "board.depWouldUnblock" },
  "still-blocked": { tone: "r", color: colors.red, labelKey: "board.depWouldRemainBlocked" },
}

/** @spec UTTV-REQ-1 */
export const TaskCard = React.memo(function TaskCard({
  card,
  isSelected,
  dependencyHighlight,
  assignee,
  onSelect,
  onOpenConversation,
  onHover,
}: TaskCardProps) {
  const { t } = useTranslation()
  const c = useColors()
  const task = card.node
  const [isDragging, setIsDragging] = useState(false)
  const [hover, setHover] = useState(false)
  const cardRef = useRef<any>(null)

  const depConfig = dependencyHighlight ? DEPENDENCY_HIGHLIGHT_CONFIG[dependencyHighlight] : null

  // Attach native drag events (RNW doesn't forward drag events). The whole
  // card is the handle, like the prototype (`.tcard { cursor: grab }`).
  useEffect(() => {
    const el = cardRef.current as HTMLElement | null
    if (!el || typeof el.addEventListener !== "function") return
    el.draggable = true
    const handleDragStart = (e: DragEvent) => {
      e.dataTransfer?.setData("text/plain", task.nodeId)
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move"
        e.dataTransfer.setDragImage?.(el, 20, 20)
      }
      // Hide original after a tick (browser needs it visible to capture drag image)
      requestAnimationFrame(() => setIsDragging(true))
    }
    const handleDragEnd = () => {
      setIsDragging(false)
    }
    el.addEventListener("dragstart", handleDragStart)
    el.addEventListener("dragend", handleDragEnd)
    return () => {
      el.removeEventListener("dragstart", handleDragStart)
      el.removeEventListener("dragend", handleDragEnd)
    }
  }, [task.nodeId])

  // Attach hover events via native DOM (RNW onHoverIn/onHoverOut not always reliable)
  useEffect(() => {
    const el = cardRef.current as HTMLElement | null
    if (!el || typeof el.addEventListener !== "function") return
    const handleMouseEnter = () => {
      setHover(true)
      onHover?.(task.nodeId)
    }
    const handleMouseLeave = () => {
      setHover(false)
      onHover?.(null)
    }
    el.addEventListener("mouseenter", handleMouseEnter)
    el.addEventListener("mouseleave", handleMouseLeave)
    return () => {
      el.removeEventListener("mouseenter", handleMouseEnter)
      el.removeEventListener("mouseleave", handleMouseLeave)
    }
  }, [onHover, task.nodeId])

  const hoursExtra = useTaskCardExtra(task.nodeId, task.channelId)
  const tags = task.tags

  // Left accent strip: running / working → amber, blocked → red (the
  // prototype's In Progress / Blocked cards carry a coloured edge).
  const edge =
    task.running || task.state === "working"
      ? colors.amber
      : task.state === "blocked"
        ? colors.red
        : null

  // Border: dependency highlight > selected > hairline (transparent).
  const borderColor = depConfig
    ? depConfig.color
    : isSelected
      ? c.borderAccentStrong
      : "transparent"
  const backgroundColor = depConfig ? c.tint[depConfig.tone].bg : c.bgStep

  return (
    <Pressable
      onPress={() => onSelect(task.nodeId)}
      testID={`task-card-${task.nodeId}`}
      {...(Platform.OS === "web" ? ({ "data-task-card": true } as any) : {})}
    >
      <View
        ref={cardRef}
        style={[
          {
            borderRadius: 16,
            backgroundColor,
            borderWidth: 1,
            borderColor,
            padding: 14,
            gap: 10,
            opacity: isDragging ? 0.4 : 1,
            overflow: "hidden",
          },
          Platform.OS === "web"
            ? ({
                cursor: "grab",
                userSelect: "none",
                boxShadow: hover ? c.liftSmHover : c.liftSm,
                transform: hover && !isDragging ? "translateY(-2px)" : "none",
                transition:
                  "box-shadow 0.3s cubic-bezier(.16,1,.3,1), transform 0.3s cubic-bezier(.16,1,.3,1), border-color 0.2s, opacity 0.2s",
              } as any)
            : null,
        ]}
      >
        {edge ? (
          <View
            style={{
              position: "absolute",
              left: 0,
              top: 10,
              bottom: 10,
              width: 3,
              borderRadius: 2,
              backgroundColor: edge,
            }}
          />
        ) : null}

        {/* Row 0: where the task sits below the scope (UTTV-REQ-1) */}
        {card.path.length > 0 ? (
          <T step="codenote" tone="text3" numberOfLines={1} testID={`task-card-path-${task.nodeId}`}>
            {card.path.join(" › ")}
          </T>
        ) : null}

        {/* Row 1: status glyph + title */}
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
          <View
            style={{
              width: 18,
              height: 18,
              alignItems: "center",
              justifyContent: "center",
              marginTop: 0,
            }}
          >
            <StatusMark state={task.state} running={task.running} />
          </View>
          <T step="sm" style={{ flex: 1 }} numberOfLines={3}>
            {task.text}
          </T>
        </View>

        {/* Row 2: tags + agent-hours (WS2) */}
        {tags.length > 0 || hoursExtra ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {tags.slice(0, 3).map((tag) => (
              <Badge key={tag} tone="neutral" sm>
                {`#${tag}`}
              </Badge>
            ))}
            {tags.length > 3 ? (
              <T step="codenote" tone="text3">
                +{tags.length - 3}
              </T>
            ) : null}
            {hoursExtra}
          </View>
        ) : null}

        {/* Row 3: dependency notes */}
        {depConfig ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Ph
              name={dependencyHighlight === "will-unblock" ? "lock-key-open" : "lock-key"}
              size={12}
              color={depConfig.color}
            />
            <T step="12" color={depConfig.color}>
              {t(depConfig.labelKey)}
            </T>
          </View>
        ) : isDependencyBlocked(task) ? (
          // The single red lock of the tree (ui/DepLock), only while a
          // dependency is unresolved; the tooltip names the blockers.
          <View style={{ flexDirection: "row", alignSelf: "flex-start" }} testID={`task-card-dep-lock-${task.nodeId}`}>
            <DepLock
              dependencies={task.dependencies}
              blockers={task.blockers}
              blockStatus={task.blockStatus}
              reasonPrefix={t("todo.dep.waitsOn")}
              size={13}
            />
          </View>
        ) : null}

        {/* Row 4: assignee + conversation */}
        {task.assignee || task.channelId ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {task.assignee ? (
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}
              >
                <Avatar
                  name={assignee?.name ?? task.assignee.id}
                  imageUrl={assignee?.avatarUrl}
                  size={20}
                  isAgent={task.assignee.kind === "agent"}
                />
                <T step="12" tone="text2" ellipsis style={{ flexShrink: 1 }}>
                  {assignee?.name ?? task.assignee.id.slice(0, 12)}
                </T>
              </View>
            ) : (
              <View style={{ flex: 1 }} />
            )}

            {task.channelId ? (
              <Pressable
                onPress={(e) => {
                  e.stopPropagation?.()
                  onOpenConversation(task.channelId!)
                }}
                hitSlop={6}
                {...(Platform.OS === "web" ? ({ title: t("board.conversation") } as any) : {})}
                style={{ flexDirection: "row", alignItems: "center", gap: 3 }}
              >
                <Ph name="chat-circle" size={13} color={c.text3} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  )
})
