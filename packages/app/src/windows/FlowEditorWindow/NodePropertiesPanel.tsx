/**
 * NodePropertiesPanel — Right sidebar for editing the selected node
 *
 * Shows and allows editing:
 * - Node label
 * - Node description
 * - Instructions (for action nodes that create tasks)
 * - Role (agentId or 'human')
 * - Input gates (add/remove/edit) — with artifact selector
 * - Output gates (add/remove/edit) — with artifact selector
 *
 * Supports two rendering variants:
 * - 'inline' (default): renders as a fixed-width sidebar (desktop)
 * - 'drawer': renders as the body content inside a Drawer overlay (mobile)
 */

import type { Gate, Artifact, Trigger, TriggerType } from "@teros/workflows"
import { EmptyState, IconBtn, Ph, T, Tile } from "../../components/ui/ds"
import { NODE_TYPE_META, type FlowNodeData, type NodeType, createDefaultGate } from "./types"
import { useTranslation } from "react-i18next"
import type { ProjectSummary } from "../TodoWindow/data/todoStore"
import { GateEditor } from "./GateEditor"
import type { AgentMapEntry, MemberType } from "../BoardWindow/board-utils"
import { getAvatarBorderColor, inferMemberType } from "../BoardWindow/board-utils"
import {
  useFlowEditorTheme,
  useFlowEditorStyles,
  type FlowEditorStyles,
} from "./useFlowEditorTheme"

interface NodePropertiesPanelProps {
  nodeData: FlowNodeData | null
  nodeId: string | null
  onChange: (updates: Partial<FlowNodeData>) => void
  onDelete: () => void
  onDuplicate: () => void
  /** Available artifacts for the gate selector */
  artifacts?: Artifact[]
  /** Whether artifacts are currently loading */
  artifactsLoading?: boolean
  /** Available projects for the project override selector (action nodes) */
  projects?: ProjectSummary[]
  /** Workspace members (agents + humans) for the assignee selector (action nodes) */
  workspaceMembers?: Record<string, AgentMapEntry>
  /** Rendering variant: 'inline' = fixed sidebar, 'drawer' = drawer body */
  variant?: "inline" | "drawer"
  /** Called when the drawer requests to close (only used in drawer mode) */
  onClose?: () => void
  /** Called when user clicks "Edit Schema" on a selected artifact */
  onEditArtifact?: (artifact: Artifact) => void
  /** Called when user clicks "Create New Artifact" */
  onCreateArtifact?: () => void
}

export function NodePropertiesPanel({
  nodeData,
  nodeId,
  onChange,
  onDelete,
  onDuplicate,
  artifacts = [],
  artifactsLoading = false,
  projects = [],
  workspaceMembers = {},
  variant = "inline",
  onClose,
  onEditArtifact,
  onCreateArtifact,
}: NodePropertiesPanelProps) {
  const t = useFlowEditorTheme()
  const { t: tr } = useTranslation()
  const s = usePanelStyles()
  const isDrawer = variant === "drawer"

  if (!nodeData || !nodeId) {
    return (
      <div style={isDrawer ? s.drawerBody : s.panel}>
        <div style={s.emptyState}>
          <EmptyState
            icon="crosshair"
            title={tr("flowEditor.node.emptyTitle")}
            text={tr("flowEditor.node.emptyText")}
          />
        </div>
      </div>
    )
  }

  const meta = NODE_TYPE_META[nodeData.nodeType]

  const updateInputGate = (index: number, gate: Gate) => {
    const gates = [...nodeData.inputs]
    gates[index] = gate
    onChange({ inputs: gates })
  }

  const removeInputGate = (index: number) => {
    const gates = nodeData.inputs.filter((_, i) => i !== index)
    onChange({ inputs: gates })
  }

  const addInputGate = () => {
    const gate = createDefaultGate("input", nodeData.inputs.length)
    onChange({ inputs: [...nodeData.inputs, gate] })
  }

  const updateOutputGate = (index: number, gate: Gate) => {
    const gates = [...nodeData.outputs]
    gates[index] = gate
    onChange({ outputs: gates })
  }

  const removeOutputGate = (index: number) => {
    const gates = nodeData.outputs.filter((_, i) => i !== index)
    onChange({ outputs: gates })
  }

  const addOutputGate = () => {
    const gate = createDefaultGate("output", nodeData.outputs.length)
    onChange({ outputs: [...nodeData.outputs, gate] })
  }

  return (
    <div style={isDrawer ? s.drawerBody : s.panel}>
      {/* Header */}
      <div style={s.header}>
        <Tile xs icon={meta.phIcon} />
        <T step="sm" ellipsis style={{ flex: 1 }}>
          {tr("flowEditor.node.properties", { label: meta.label })}
        </T>
        {meta.canDuplicate && (
          <IconBtn icon="copy" plain sm onPress={onDuplicate} title={tr("flowEditor.node.duplicate")} />
        )}
        {meta.canDelete && (
          <IconBtn icon="trash" plain sm danger onPress={onDelete} title={tr("flowEditor.node.delete")} />
        )}
        {isDrawer && onClose && <IconBtn icon="x" plain sm onPress={onClose} title={tr("common.close")} />}
      </div>

      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "14px 16px 20px",
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        {/* Label */}
        <div>
          <label style={s.label}>{tr("flowEditor.node.label")}</label>
          <input
            type="text"
            value={nodeData.label}
            onChange={(e) => onChange({ label: e.target.value })}
            style={s.input}
            placeholder={tr("flowEditor.node.labelPlaceholder")}
          />
        </div>

        {/* Description */}
        <div>
          <label style={s.label}>{tr("flowEditor.node.description")}</label>
          <textarea
            value={nodeData.description}
            onChange={(e) => onChange({ description: e.target.value })}
            style={s.textarea}
            placeholder={tr("flowEditor.node.descriptionPlaceholder")}
          />
        </div>

        {/* Assignee selector (only for action nodes) */}
        {meta.createsTask && (
          <AssigneeSelector
            value={nodeData.role}
            workspaceMembers={workspaceMembers}
            onChange={(role) => onChange({ role })}
          />
        )}

        {/* Instructions (only for action nodes) */}
        {meta.createsTask && (
          <div>
            <label style={s.label}>{tr("flowEditor.node.instructions")}</label>
            <textarea
              value={nodeData.instructions}
              onChange={(e) => onChange({ instructions: e.target.value })}
              style={s.code}
              placeholder={tr("flowEditor.node.instructionsPlaceholder", { token: "{{variable}}" })}
            />
          </div>
        )}

        {/* Project override (only for action nodes) */}
        {meta.createsTask && (
          <div>
            <label style={s.label}>{tr("flowEditor.node.projectOverride")}</label>
            <select
              value={nodeData.projectId ?? ""}
              onChange={(e) => onChange({ projectId: e.target.value || undefined })}
              style={s.input}
            >
              <option value="">{tr("flowEditor.node.useFlowDefault")}</option>
              {projects.map((p) => (
                <option key={p.nodeId} value={p.nodeId}>
                  {p.name}
                </option>
              ))}
            </select>
            <div style={s.help}>{tr("flowEditor.node.projectHelp")}</div>
          </div>
        )}

        {/* State selector (only for action nodes) */}
        {meta.createsTask && (
          <StateSelector
            value={extractTargetColumnId(nodeData.data)}
            onChange={(state) => onChange({ data: { ...nodeData.data, targetColumn: state } })}
          />
        )}

        {/* Function code (only for function nodes) */}
        {nodeData.nodeType === "function" && (
          <div>
            <label style={s.label}>{tr("flowEditor.node.functionCode")}</label>
            <textarea
              value={String(nodeData.data?.code || "")}
              onChange={(e) => onChange({ data: { ...nodeData.data, code: e.target.value } })}
              style={s.code}
              placeholder={tr("flowEditor.node.functionPlaceholder")}
            />
            <div style={s.help}>{tr("flowEditor.node.functionHelp")}</div>
          </div>
        )}

        {/* Integration config (only for integration nodes) */}
        {nodeData.nodeType === "integration" && (
          <div>
            <label style={s.label}>{tr("flowEditor.node.integrationMca")}</label>
            <input
              type="text"
              value={String(nodeData.data?.mcaId || "")}
              onChange={(e) => onChange({ data: { ...nodeData.data, mcaId: e.target.value } })}
              style={s.input}
              placeholder={tr("flowEditor.node.integrationPlaceholder")}
            />
            <div style={s.help}>{tr("flowEditor.node.integrationHelp")}</div>
          </div>
        )}

        {/* Trigger configuration (only for start nodes) */}
        {nodeData.nodeType === "start" && (
          <TriggerConfig
            value={extractTrigger(nodeData.data)}
            onChange={(trigger) => onChange({ data: { ...nodeData.data, trigger } })}
          />
        )}

        {/* Input Gates */}
        <div>
          <div style={s.sectionHeader}>
            <span style={{ color: t.tint.a.tx, display: "flex", alignItems: "center", gap: 6 }}>
              <Ph name="arrow-left" size={12} color={t.warning} /> {tr("flowEditor.node.inputGates")}
            </span>
            <span style={{ flex: 1 }} />
            <button onClick={addInputGate} style={s.addButton}>
              <Ph name="plus" size={11} color={t.text2} /> {tr("flowEditor.node.addGate")}
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
            {nodeData.inputs.length === 0 && <div style={s.emptyGates}>{tr("flowEditor.node.noInputGates")}</div>}
            {nodeData.inputs.map((gate, index) => (
              <GateEditor
                key={gate.gateId}
                gate={gate}
                direction="input"
                index={index}
                onChange={(g) => updateInputGate(index, g)}
                onRemove={() => removeInputGate(index)}
                canRemove={true}
                artifacts={artifacts}
                artifactsLoading={artifactsLoading}
                onEditArtifact={onEditArtifact}
                onCreateArtifact={onCreateArtifact}
              />
            ))}
          </div>
        </div>

        {/* Output Gates */}
        <div>
          <div style={s.sectionHeader}>
            <span style={{ color: t.tint.g.tx, display: "flex", alignItems: "center", gap: 6 }}>
              {tr("flowEditor.node.outputGates")} <Ph name="arrow-right" size={12} color={t.success} />
            </span>
            <span style={{ flex: 1 }} />
            <button onClick={addOutputGate} style={s.addButton}>
              <Ph name="plus" size={11} color={t.text2} /> {tr("flowEditor.node.addGate")}
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
            {nodeData.outputs.length === 0 && <div style={s.emptyGates}>{tr("flowEditor.node.noOutputGates")}</div>}
            {nodeData.outputs.map((gate, index) => (
              <GateEditor
                key={gate.gateId}
                gate={gate}
                direction="output"
                index={index}
                onChange={(g) => updateOutputGate(index, g)}
                onRemove={() => removeOutputGate(index)}
                canRemove={true}
                artifacts={artifacts}
                artifactsLoading={artifactsLoading}
                onEditArtifact={onEditArtifact}
                onCreateArtifact={onCreateArtifact}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

// ============================================================================
// ASSIGNEE SELECTOR — Dropdown for selecting agent or human assignee
// ============================================================================

interface AssigneeSelectorProps {
  value: string
  workspaceMembers: Record<string, AgentMapEntry>
  onChange: (role: string) => void
}

function AssigneeSelector({ value, workspaceMembers, onChange }: AssigneeSelectorProps) {
  const t = useFlowEditorTheme()
  const { t: tr } = useTranslation()
  const s = usePanelStyles()
  // Build sorted list: agents first, then humans, alphabetically within each group
  const memberEntries = Object.entries(workspaceMembers)
  const agents = memberEntries
    .filter(([id, entry]) => (entry.type ?? inferMemberType(id)) === "agent")
    .sort((a, b) => a[1].name.localeCompare(b[1].name))
  const humans = memberEntries
    .filter(([id, entry]) => (entry.type ?? inferMemberType(id)) === "human")
    .sort((a, b) => a[1].name.localeCompare(b[1].name))

  const selectedEntry = value ? workspaceMembers[value] : undefined
  const selectedType: MemberType | undefined =
    selectedEntry?.type ?? (value ? inferMemberType(value) : undefined)

  return (
    <div>
      <label style={s.label}>{tr("flowEditor.node.assignee.label")}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)} style={s.input}>
        <option value="">{tr("flowEditor.node.assignee.placeholder")}</option>
        {agents.length > 0 && (
          <optgroup label={tr("flowEditor.node.assignee.agents")}>
            {agents.map(([id, entry]) => (
              <option key={id} value={id}>
                {entry.name}
              </option>
            ))}
          </optgroup>
        )}
        {humans.length > 0 && (
          <optgroup label={tr("flowEditor.node.assignee.humans")}>
            {humans.map(([id, entry]) => (
              <option key={id} value={id}>
                {entry.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {/* Selected assignee preview with avatar */}
      {selectedEntry && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            marginTop: 8,
            padding: "8px 10px",
            background: t.nestBg,
            borderRadius: 12,
          }}
        >
          <AvatarBadge
            name={selectedEntry.name}
            avatarUrl={selectedEntry.avatarUrl}
            borderColor={getAvatarBorderColor(value, selectedType)}
            size={28}
          />
          <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
            <span
              style={{
                fontSize: 13,
                color: t.text,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {selectedEntry.name}
            </span>
            <span
              style={{
                fontSize: 10,
                letterSpacing: 1.3,
                textTransform: "uppercase",
                color: selectedType === "human" ? t.tint.m.tx : t.accent,
              }}
            >
              {selectedType === "human"
                ? tr("flowEditor.node.assignee.typeHuman")
                : selectedType === "agent"
                  ? tr("flowEditor.node.assignee.typeAgent")
                  : selectedType}
            </span>
          </div>
        </div>
      )}
      {value && !selectedEntry && (
        <div style={{ ...s.help, color: t.tint.a.tx }}>
          {tr("flowEditor.node.assignee.notFound", { id: value })}
        </div>
      )}
      {!value && <div style={s.help}>{tr("flowEditor.node.assignee.hint")}</div>}
    </div>
  )
}

/**
 * Avatar badge — circular avatar with colored border.
 * Used in the assignee selector preview and on canvas nodes.
 */
export function AvatarBadge({
  name,
  avatarUrl,
  borderColor,
  size = 24,
}: {
  name: string
  avatarUrl?: string
  borderColor: string
  size?: number
}) {
  const t = useFlowEditorTheme()
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        style={{
          width: size,
          height: size,
          borderRadius: "50%",
          border: `2px solid ${borderColor}`,
          objectFit: "cover",
          flexShrink: 0,
        }}
      />
    )
  }
  // Fallback: initials in a colored circle
  const initials = name
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase()
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        border: `2px solid ${borderColor}`,
        background: t.tile,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: t.fontSerif,
        fontSize: size * 0.4,
        color: t.text,
        flexShrink: 0,
        boxSizing: "border-box",
      }}
    >
      {initials}
    </div>
  )
}

// ============================================================================
// STATE SELECTOR — the state the created task lands in (UTTX-REQ-4)
// ============================================================================

/** Extract the target column ID from node data (stored as node.data.targetColumn). */
function extractTargetColumnId(data: Record<string, unknown> | undefined): string | undefined {
  if (!data) return undefined
  const target = data.targetColumn
  if (typeof target === "string") return target
  if (target && typeof target === "object" && "columnId" in target) {
    return String((target as { columnId: string }).columnId)
  }
  return undefined
}

/** The states a flow offers for a created task; with none stored the backend creates it in `planning`. */
const TASK_TARGET_STATES = ["planning", "pending"] as const

interface StateSelectorProps {
  value: string | undefined
  onChange: (state: string) => void
}

/** @spec UTTX-REQ-4 */
function StateSelector({ value, onChange }: StateSelectorProps) {
  const { t } = useTranslation()
  const s = usePanelStyles()
  return (
    <div>
      <label style={s.label}>{t("flowEditor.taskTarget.state")}</label>
      <select
        value={value === undefined ? "planning" : value}
        onChange={(e) => onChange(e.target.value)}
        style={s.input}
        data-testid="flow-node-state-select"
      >
        {TASK_TARGET_STATES.map((state) => (
          <option key={state} value={state}>
            {t(`todo.state.${state}`)}
          </option>
        ))}
      </select>
      <div style={s.help}>{t("flowEditor.taskTarget.stateHint")}</div>
    </div>
  )
}

/** The events recorded for tasks of the tree that a flow can start on (UTTX-REQ-4, UTT-REQ-14). */
const TASK_EVENT_TOPICS = ["task_created", "task_started", "task_completed", "task_blocked", "task_state_changed", "task_assigned"] as const

// ============================================================================
// TRIGGER CONFIG — Trigger configuration for Start nodes
// ============================================================================

/** Extract trigger config from node data. */
function extractTrigger(data: Record<string, unknown> | undefined): Trigger | undefined {
  if (!data) return undefined
  const trigger = data.trigger
  if (trigger && typeof trigger === "object" && "type" in trigger) {
    return trigger as Trigger
  }
  return undefined
}

interface TriggerConfigProps {
  value: Trigger | undefined
  onChange: (trigger: Trigger | undefined) => void
}

function TriggerConfig({ value, onChange }: TriggerConfigProps) {
  const t = useFlowEditorTheme()
  const { t: tr } = useTranslation()
  const s = usePanelStyles()
  const triggerType: TriggerType = value?.type ?? "manual"

  const updateTrigger = (type: TriggerType, config?: Record<string, unknown>) => {
    onChange({
      triggerId: value?.triggerId ?? "trigger_1",
      type,
      config: config ?? {},
    })
  }

  const updateConfig = (config: Record<string, unknown>) => {
    onChange({
      triggerId: value?.triggerId ?? "trigger_1",
      type: triggerType,
      config: { ...value?.config, ...config },
    })
  }

  return (
    <div>
      <div style={s.sectionHeader}>
        <span style={{ color: t.accent, display: "flex", alignItems: "center", gap: 6 }}>
          <Ph name="clock" size={12} color={t.accent} /> {tr("flowEditor.node.trigger.title")}
        </span>
      </div>

      {/* Trigger type selector */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
        {(
          [
            [
              "manual",
              tr("flowEditor.node.trigger.manual"),
              "hand-tap",
              () => updateTrigger("manual"),
            ],
            [
              "schedule",
              tr("flowEditor.node.trigger.schedule"),
              "clock",
              () => updateTrigger("schedule", { cronExpression: "" }),
            ],
            [
              "webhook",
              tr("flowEditor.node.trigger.webhook"),
              "webhooks-logo",
              () => updateTrigger("webhook", { secret: "" }),
            ],
            [
              "event",
              tr("flowEditor.node.trigger.event"),
              "lightning",
              () => updateTrigger("event", { topic: "" }),
            ],
          ] as [TriggerType, string, string, () => void][]
        ).map(([type, label, icon, onPick]) => {
          const on = triggerType === type
          return (
            <button key={type} onClick={onPick} style={{ ...s.chip, ...(on ? s.chipOn : {}) }}>
              <Ph name={icon} size={12} color={on ? t.accent : t.text2} />
              {label}
            </button>
          )
        })}
      </div>

      {/* Manual trigger info */}
      {triggerType === "manual" && (
        <div style={s.help}>{tr("flowEditor.node.trigger.manualHelp")}</div>
      )}

      {/* Schedule trigger config */}
      {triggerType === "schedule" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
          <label style={s.label}>{tr("flowEditor.node.trigger.cronExpression")}</label>
          <input
            type="text"
            value={String(value?.config?.cronExpression ?? "")}
            onChange={(e) => updateConfig({ cronExpression: e.target.value })}
            placeholder="*/5 * * * *"
            style={{ ...s.input, fontFamily: t.fontMono, fontSize: 12 }}
          />
          <div style={s.help}>{tr("flowEditor.node.trigger.cronHelp")}</div>
        </div>
      )}

      {/* Webhook trigger config */}
      {triggerType === "webhook" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
          <label style={s.label}>{tr("flowEditor.node.trigger.secret")}</label>
          <input
            type="text"
            value={String(value?.config?.secret ?? "")}
            onChange={(e) => updateConfig({ secret: e.target.value })}
            placeholder={tr("flowEditor.node.trigger.secretPlaceholder")}
            style={s.input}
          />
          <div style={s.help}>{tr("flowEditor.node.trigger.webhookHelp")}</div>
        </div>
      )}

      {/* Event trigger config */}
      {triggerType === "event" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
          <label style={s.label}>{tr("flowEditor.node.trigger.eventTopic")}</label>
          <select
            value={String(value?.config?.topic ?? "")}
            onChange={(e) => updateConfig({ topic: e.target.value })}
            style={{ ...s.input, fontFamily: t.fontMono, fontSize: 12 }}
          >
            <option value="">{tr("flowEditor.node.trigger.selectEvent")}</option>
            {/* The events recorded for tasks of the tree (UTTX-REQ-4). */}
            <optgroup label={tr("flowEditor.taskEvents.group")}>
              {TASK_EVENT_TOPICS.map((topic) => (
                <option key={topic} value={`todo.${topic}`}>
                  {tr(`flowEditor.taskEvents.${topic}`)}
                </option>
              ))}
            </optgroup>
            <optgroup label="Gmail">
              <option value="gmail.email_received">
                {tr("flowEditor.node.trigger.events.emailReceived")}
              </option>
            </optgroup>
            <optgroup label={tr("flowEditor.node.trigger.groups.scheduler")}>
              <option value="scheduler.reminder">
                {tr("flowEditor.node.trigger.events.reminder")}
              </option>
              <option value="scheduler.recurring_task">
                {tr("flowEditor.node.trigger.events.recurringTask")}
              </option>
            </optgroup>
            <optgroup label={tr("flowEditor.node.trigger.groups.workflows")}>
              <option value="workflow.execution_completed">
                {tr("flowEditor.node.trigger.events.executionCompleted")}
              </option>
              <option value="workflow.execution_failed">
                {tr("flowEditor.node.trigger.events.executionFailed")}
              </option>
            </optgroup>
            <optgroup label={tr("flowEditor.node.trigger.groups.channel")}>
              <option value="channel:turn_start">
                {tr("flowEditor.node.trigger.events.turnStart")}
              </option>
              <option value="channel:turn_end">
                {tr("flowEditor.node.trigger.events.turnEnd")}
              </option>
            </optgroup>
          </select>
          <div style={s.help}>{tr("flowEditor.node.trigger.eventHelp")}</div>
        </div>
      )}
    </div>
  )
}

// ============================================================================
// SHARED STYLES (theme-adaptive via useFlowEditorTheme)
// ============================================================================

function usePanelStyles(): Record<string, React.CSSProperties> &
  Pick<
    FlowEditorStyles,
    "label" | "input" | "textarea" | "code" | "help" | "sectionHeader" | "chip" | "chipOn"
  > {
  const t = useFlowEditorTheme()
  const ds = useFlowEditorStyles()
  return {
    label: ds.label,
    input: ds.input,
    textarea: ds.textarea,
    code: ds.code,
    help: ds.help,
    sectionHeader: ds.sectionHeader,
    chip: ds.chip,
    chipOn: ds.chipOn,
    panel: {
      width: 320,
      minWidth: 320,
      background: t.sidebarBg,
      borderLeft: `1px solid ${t.sidebarBorder}`,
      display: "flex",
      flexDirection: "column",
      overflow: "hidden",
      fontFamily: t.fontSans,
    },
    drawerBody: {
      width: "100%",
      flex: 1,
      background: t.sidebarBg,
      display: "flex",
      flexDirection: "column",
      overflow: "hidden",
      fontFamily: t.fontSans,
    },
    emptyState: {
      flex: 1,
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      textAlign: "center",
      padding: 20,
    },
    header: {
      display: "flex",
      alignItems: "center",
      gap: 10,
      minHeight: 52,
      padding: "10px 12px 10px 16px",
      borderBottom: `1px solid ${t.sidebarBorder}`,
      flexShrink: 0,
    },
    addButton: ds.btnSm,
    emptyGates: {
      fontFamily: t.fontSans,
      fontSize: 12,
      color: t.text3,
      textAlign: "center",
      padding: "10px 0",
    },
  }
}
