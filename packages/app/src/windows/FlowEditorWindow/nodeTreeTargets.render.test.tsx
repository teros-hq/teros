/**
 * The flow editor's node panel offers a project of the Tasks tree and a state
 * where it offered a board column, and the events recorded for tree tasks
 * where it offered board task events
 * (docs/specs/tasks/20261126_task-tree-external.md, UTTX-REQ-4).
 *
 *   cd packages/app && npx vitest run src/windows/FlowEditorWindow/nodeTreeTargets
 */
import "../../i18n"
import { fireEvent } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import i18n from "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import type { ProjectSummary } from "../TodoWindow/data/todoStore"
import { NodePropertiesPanel } from "./NodePropertiesPanel"
import type { FlowNodeData } from "./types"

const en = (key: string) => i18n.t(key, { lng: "en-US" }) as string

const project = (nodeId: string, name: string): ProjectSummary => ({
  nodeId, parentId: null, name, description: "", context: "", project: null, archived: false, archivedAt: null,
  counts: { planning: 0, pending: 0, working: 0, blocked: 0, review: 0, done: 0, cancelled: 0 }, total: 0, createdAt: 0, updatedAt: 0,
})

const node = (nodeType: FlowNodeData["nodeType"], data: Record<string, unknown> = {}): FlowNodeData => ({
  nodeType, label: nodeType, description: "", instructions: "", role: "agent_1", color: "#000", direction: "right", inputs: [], outputs: [], data,
})

const optionsOf = (select: HTMLSelectElement) => Array.from(select.options).map((o) => [o.value, o.textContent])

describe("flow editor on the task tree", () => {
  it("[UTTX-AC-4] an action node offers the tree's projects and the states planning and pending, and stores the chosen state", () => {
    const onChange = vi.fn()
    const r = renderWithTamagui(
      <NodePropertiesPanel
        nodeData={node("action", { targetColumn: "pending" })}
        nodeId="n1"
        onChange={onChange}
        onDelete={() => {}}
        onDuplicate={() => {}}
        projects={[project("proj_web", "Website")]}
      />,
    )
    const projectOption = r.container.querySelector('option[value="proj_web"]')
    expect(projectOption?.textContent).toBe("Website")
    const state = r.getByTestId("flow-node-state-select") as HTMLSelectElement
    expect(optionsOf(state)).toEqual([
      ["planning", en("todo.state.planning")],
      ["pending", en("todo.state.pending")],
    ])
    expect(state.value).toBe("pending")
    fireEvent.change(state, { target: { value: "planning" } })
    expect(onChange).toHaveBeenCalledWith({ data: { targetColumn: "planning" } })
  })

  it("[UTTX-AC-4] a start node's event trigger offers the events of tree tasks and no board events", () => {
    const r = renderWithTamagui(
      <NodePropertiesPanel
        nodeData={node("start", { trigger: { triggerId: "trigger_1", type: "event", config: {} } })}
        nodeId="n0"
        onChange={() => {}}
        onDelete={() => {}}
        onDuplicate={() => {}}
      />,
    )
    const values = Array.from(r.container.querySelectorAll("option")).map((o) => o.getAttribute("value"))
    for (const topic of ["todo.task_created", "todo.task_started", "todo.task_completed", "todo.task_blocked", "todo.task_state_changed", "todo.task_assigned"])
      expect(values).toContain(topic)
    expect(values.filter((v) => v?.startsWith("board."))).toEqual([])
  })
})
