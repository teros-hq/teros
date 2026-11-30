/**
 * Dependencies draw a single red lock, and only while one is unresolved
 * (Pablo, 17-nov — it replaces the green/orange/red semaforo).
 *
 * The acceptance is negative as much as positive:
 *   - a row with no dependencies, or with every blocker done/cancelled, shows
 *     NOTHING (the silence is the signal that it is free);
 *   - no row ever shows a colour dot, whatever its state;
 *   - a task whose own STATE is `blocked` but whose dependencies are released
 *     gets no lock — the lock is about unresolved dependencies, not the state;
 *   - the tooltip names the blocker, so the lock is never blind;
 *   - the red is legible on the crema sheet (light) and on the dark sheet.
 *
 *   cd packages/app && npx vitest run src/windows/TodoWindow/ui/depLock
 */
import { fireEvent } from "@testing-library/react"
import { Theme } from "tamagui"
import { describe, expect, it } from "vitest"
import "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import type { DependencyRef } from "../model/types"
import { DepLock, isDependencyBlocked, unresolvedBlockers } from "./DepLock"
import { dark, light } from "./tokens"

const blocker = (nodeId: string, text: string, state: DependencyRef["state"]): DependencyRef => ({ nodeId, text, state })

/** The lock's gate: blockers → visible only while one is unresolved. */
const task = (blockers: DependencyRef[]) => ({ dependencies: blockers.map((b) => b.nodeId), blockers })

const lockOf = (root: HTMLElement) => root.querySelector('[data-testid="todo-dep-lock"]') as HTMLElement | null

/** The Phosphor glyph carries the colour on the web (Icon.web.tsx → <i style>). */
const glyphColor = (lock: HTMLElement) => {
  const glyph = lock.querySelector("i") as HTMLElement | null
  return glyph?.style.color ?? ""
}

const rgb = (hex: string) => {
  const n = hex.replace("#", "")
  return `rgb(${parseInt(n.slice(0, 2), 16)}, ${parseInt(n.slice(2, 4), 16)}, ${parseInt(n.slice(4, 6), 16)})`
}

describe("DepLock — the single red lock", () => {
  it("renders nothing when the task has no dependencies", () => {
    const { container } = renderWithTamagui(<DepLock dependencies={[]} blockers={[]} />)
    // The Tamagui wrapper leaves an empty span; what matters is no mark at all.
    expect(lockOf(container)).toBeNull()
    expect(container.textContent).toBe("")
  })

  it("renders nothing when every dependency is released (done or cancelled)", () => {
    const t2 = task([blocker("a", "Ship the API", "done"), blocker("b", "Dropped idea", "cancelled")])
    const { container } = renderWithTamagui(<DepLock {...t2} />)
    expect(lockOf(container)).toBeNull()
    expect(container.querySelector('[data-testid="todo-dep-dot"]')).toBeNull()
  })

  it("shows exactly one lock while a dependency is unresolved, and no colour dot", () => {
    const t2 = task([blocker("a", "Ship the API", "done"), blocker("b", "Fix the hero", "working")])
    const { container } = renderWithTamagui(<DepLock {...t2} reasonPrefix="Espera a:" />)
    const locks = container.querySelectorAll('[data-testid="todo-dep-lock"]')
    expect(locks).toHaveLength(1)
    // No dot of any colour anywhere in the row.
    expect(container.querySelector('[data-testid="todo-dep-dot"]')).toBeNull()
    // FAQ the reason is there even without hovering: the lock is never blind.
    expect(locks[0].getAttribute("aria-label")).toMatch(/Fix the hero/)
  })

  it("names the blocker (and its state) when the lock is opened", () => {
    const t2 = task([blocker("b", "Fix the hero", "working")])
    const { container } = renderWithTamagui(<DepLock {...t2} reasonPrefix="Espera a:" />)
    const lock = lockOf(container)!
    // RN-web's Pressable listens on click (the touch tap path).
    fireEvent.click(lock)
    const reason = container.querySelector('[data-testid="todo-dep-reason"]') as HTMLElement
    expect(reason).toBeTruthy()
    expect(reason.textContent).toContain("Fix the hero")
    // The state is shown in the user's language (the catalogue label), not the raw id.
    expect(reason.textContent).toContain("in progress")
  })

  it("keeps the lock while the blocker is in review (review does not release)", () => {
    const t2 = task([blocker("b", "Fix the hero", "review")])
    expect(isDependencyBlocked(t2)).toBe(true)
    const { container } = renderWithTamagui(<DepLock {...t2} />)
    expect(lockOf(container)).toBeTruthy()
  })

  it("the criterion is unresolved dependencies, never the task's own blocked state", () => {
    // A task in state `blocked` whose dependencies are all released: no lock.
    const t2 = task([blocker("a", "Ship the API", "done")])
    expect(isDependencyBlocked(t2)).toBe(false)
    expect(unresolvedBlockers(t2)).toHaveLength(0)
    const { container } = renderWithTamagui(<DepLock {...t2} />)
    expect(lockOf(container)).toBeNull()
  })

  it("counts only the blocking dependencies, in the task's own order", () => {
    const t2 = task([
      blocker("a", "Ship the API", "planning"),
      blocker("b", "Old thing", "done"),
      blocker("c", "Fix the hero", "pending"),
    ])
    expect(unresolvedBlockers(t2).map((b) => b.nodeId)).toEqual(["a", "c"])
  })

  it("light theme: the red is the accessible #D92D20, never the raw #EF4444", () => {
    const t2 = task([blocker("b", "Fix the hero", "working")])
    const { container } = renderWithTamagui(
      <Theme name="light">
        <DepLock {...t2} />
      </Theme>,
    )
    const color = glyphColor(lockOf(container)!)
    expect(color).toBe(rgb(light.depLock))
    expect(light.depLock).not.toBe("#EF4444")
  })

  it("dark theme: the red is the accessible #F87171", () => {
    const t2 = task([blocker("b", "Fix the hero", "working")])
    const { container } = renderWithTamagui(<DepLock {...t2} />)
    const color = glyphColor(lockOf(container)!)
    expect(color).toBe(rgb(dark.depLock))
  })

  it("both lock reds clear WCAG AA against their own sheet", () => {
    // Contrast guard: the glyph is a shape, but it must be readable as a mark
    // on the crema sheet (light) and on the dark sheet — the acceptance says
    // "probado en claro y oscuro". AA large (3:1) is the floor for a glyph;
    // both pairs land well above 4.5:1, so assert that.
    const luminance = (hex: string) => {
      const n = hex.replace("#", "")
      const ch = [0, 2, 4].map((i) => {
        const v = parseInt(n.slice(i, i + 2), 16) / 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
    }
    const ratio = (a: string, b: string) => {
      const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m)
      return (x + 0.05) / (y + 0.05)
    }
    expect(ratio(light.depLock, light.sheet)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(light.depLock, light.card)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(dark.depLock, dark.sheet)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(dark.depLock, dark.card)).toBeGreaterThanOrEqual(4.5)
  })
})
