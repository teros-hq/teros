/**
 * The dependency lock (Pablo, 17-nov): the three-colour semaforo is gone. The
 * only mark a task carries for its dependencies is a RED LOCK, and only while
 * some dependency is unresolved. A task whose blockers are all released shows
 * nothing at all — the silence is the signal that it is free.
 *
 * Criterion (do not confuse it with the task's own state): a dependency blocks
 * while its blocker has not reached done or cancelled. `blocked` as a STATE of
 * the task is a different thing and never draws this lock (the row's state dot
 * already says that). Review does NOT release (board parity: a blocker in
 * review is still working toward its verdict).
 *
 * The lock never travels alone: hovering it (or tapping on touch) names the
 * blocker — "Espera a: Título (estado)" — because a bare lock would force the
 * user to open the task to know what it waits for.
 */
import React, { useState } from "react"
import { useTranslation } from "react-i18next"
import { Pressable, View, type ViewStyle } from "react-native"
import { Ph } from "../../../components/ui/ds"
import type { DependencyRef } from "../model/types"
import { Tx } from "./kit"
import { web } from "./todoFx"
import { useTd } from "./tokens"

/** A blocker that no longer holds: it reached done or cancelled (backend isReleased). */
export const isReleasedBlocker = (b: DependencyRef): boolean => b.state === "done" || b.state === "cancelled"

/** What every row/detail needs to decide whether to draw the lock. */
export interface DepLockProps {
  /** The node's dependency ids ([] when none). */
  dependencies?: string[]
  /** The direct blockers with their current state (get-tree / get-day / get-node). */
  blockers?: DependencyRef[]
  /**
   * Legacy fallback only: payloads written before `blockers` existed. Ignored
   * whenever `blockers` is present — the titles are the source of truth.
   */
  blockStatus?: "green" | "orange" | "red" | "circular"
  /** Already-translated prefix for the tooltip ("Espera a:"). */
  reasonPrefix?: string
  size?: number
}

/** The blockers still holding the task (empty = free to start). */
export function unresolvedBlockers(p: DepLockProps): DependencyRef[] {
  return (p.blockers ?? []).filter((b) => !isReleasedBlocker(b))
}

/**
 * True only while a real dependency is unresolved. A task without dependencies
 * is never blocked; a blocker that was deleted leaves a purged reference and
 * therefore holds nothing (the backend purges on delete).
 */
export function isDependencyBlocked(p: DepLockProps): boolean {
  if ((p.dependencies?.length ?? 0) === 0) return false
  if (p.blockers) return unresolvedBlockers(p).length > 0
  // Older payload without blockers: fall back to the semaforo value once.
  return p.blockStatus !== undefined && p.blockStatus !== "green"
}

/**
 * The red lock. Renders NOTHING unless a dependency is actually unresolved —
 * rows and cards without a wait look exactly as before.
 */
export function DepLock({ dependencies, blockers, blockStatus, reasonPrefix, size = 12 }: DepLockProps) {
  const td = useTd()
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)

  const props: DepLockProps = { dependencies, blockers, blockStatus }
  if (!isDependencyBlocked(props)) return null

  const pending = unresolvedBlockers(props)
  const names = pending
    .map((b) => (b.state ? `${b.text} (${t(`todo.state.${b.state}`).toLowerCase()})` : b.text))
    .join(" · ")
  const nameless = t("todo.dep.blocked")
  const reason = names ? (reasonPrefix ? `${reasonPrefix} ${names}` : names) : nameless

  // One red per theme, tuned for its sheet: light #D92D20 (4.6:1 on the crema
  // sheet and on white cards — never the raw #EF4444, which dies at 3.6:1),
  // dark #F87171 (6.6:1 on #17131E).
  const color = td.depLock

  const lock = <Ph name={"lock-key"} size={size} color={color} />

  return (
    <Pressable
      testID="todo-dep-lock"
      accessibilityRole="button"
      accessibilityLabel={reason}
      onHoverIn={() => setOpen(true)}
      onHoverOut={() => setOpen(false)}
      onPress={(e: any) => {
        e?.stopPropagation?.()
        setOpen((v) => !v)
      }}
      style={[{ flexShrink: 0 }, web({ cursor: "help" }) as ViewStyle]}
    >
      {lock}
      {open ? (
        <View
          testID="todo-dep-reason"
          style={[
            {
              position: "absolute",
              top: "100%",
              left: 0,
              marginTop: 6,
              zIndex: 60,
              backgroundColor: td.card,
              borderRadius: 10,
              paddingHorizontal: 10,
              paddingVertical: 7,
              maxWidth: 280,
              boxShadow: `${td.elevRaised}, 0 0 0 1px ${td.borderStrong}`,
            },
            web({ whiteSpace: "normal" }) as ViewStyle,
          ]}
        >
          <Tx s={11.5} lh={15} c={td.text}>
            {reason}
          </Tx>
        </View>
      ) : null}
    </Pressable>
  )
}
