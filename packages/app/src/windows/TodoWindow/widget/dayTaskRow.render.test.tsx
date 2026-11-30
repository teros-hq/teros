/**
 * NAV-REQ-23 — the Today face of the Tasks widget shows each task's own state
 * dot; being overdue adds a tag and never repaints the dot as blocked.
 */
import { screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import i18n from "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import { DayTaskRow } from "./TodoWidget"

describe("Tasks widget, Today face rows", () => {
  it("[NAV-AC-17] an overdue working task shows the working dot and the overdue tag", () => {
    renderWithTamagui(<DayTaskRow task={{ nodeId: "late", text: "UX audit", state: "working", overdue: true }} />)
    const row = screen.getByTestId("widget-todo-task-late")
    expect(row.querySelector('[data-testid="state-dot-working"]')).not.toBeNull()
    expect(row.querySelector('[data-testid="state-dot-blocked"]')).toBeNull()
    expect(screen.getByTestId("widget-todo-overdue-late").textContent).toBe(i18n.t("todo.day.overdue"))
  })

  it("[NAV-AC-17] a task planned for today shows its state dot and no overdue tag", () => {
    renderWithTamagui(<DayTaskRow task={{ nodeId: "today", text: "Weekly team meeting", state: "pending", overdue: false }} />)
    const row = screen.getByTestId("widget-todo-task-today")
    expect(row.querySelector('[data-testid="state-dot-pending"]')).not.toBeNull()
    expect(screen.queryByTestId("widget-todo-overdue-today")).toBeNull()
  })
})
