/**
 * AgentRunnerSection — the "Claude Code runner" control of the agent editor
 * (CCR-REQ-1).
 *
 * A runner agent has **no LLM core of its own**: every To Do task assigned to
 * it is worked by a Claude Code session in the workspace's terminal host,
 * started by the backend when the task starts, reporting back through the
 * tasks MCP endpoint (`docs/specs/tasks/20261031_claude-code-runner.md`).
 *
 * Until this control existed the only way to set the flag was the
 * `mark-claude-code-runner.ts` script on the server — which required shell
 * access and made the feature invisible to anyone but the person who wrote
 * it. This section is the UI counterpart of the `runner` field now accepted
 * by `agent.update` (and by the core MCA's `update-agent` tool).
 *
 * It is deliberately a single explicit switch, not a capability in the
 * "System capabilities" list: turning it on changes what kind of agent this
 * is (its model stops being used at all), so it must be a considered action
 * with its consequence spelled out, and it belongs next to the apps — the
 * terminal capability is what makes it work.
 */

import { useState } from "react"
import { useTranslation } from "react-i18next"
import { View, type ViewStyle } from "react-native"
import { getTerosClient } from "../services/terosClientSingleton"
import { AppSpinner } from "./ui/AppSpinner"
import { FieldHelp, LGroup, LRow, SectionLabel, Switch, T, Tile } from "./ui/ds"

export interface AgentRunnerSectionProps {
  agentId?: string
  /** Current flag from agent.list / agent.updated: 'claude-code' or null. */
  runner?: "claude-code" | null
  /** Called after a successful write so the parent can refresh its state. */
  onChanged?: (runner: "claude-code" | null) => void
  style?: ViewStyle
}

export function AgentRunnerSection({ agentId, runner, onChanged, style }: AgentRunnerSectionProps) {
  const { t } = useTranslation()
  const client = getTerosClient()

  // Optimistic override until the parent re-reads the agent.
  const [local, setLocal] = useState<"claude-code" | null | undefined>(undefined)
  const [saving, setSaving] = useState(false)

  const current = local !== undefined ? local : (runner ?? null)
  const on = current === "claude-code"

  const toggle = async (next: boolean) => {
    if (!agentId || saving) return
    const value = next ? "claude-code" : null
    setSaving(true)
    setLocal(value)
    try {
      await client.agent.updateAgent({ agentId, runner: value })
      onChanged?.(value)
    } catch (err) {
      console.error("[AgentRunnerSection] Failed to set runner:", err)
      setLocal(undefined)
    } finally {
      setSaving(false)
    }
  }

  return (
    <View style={style}>
      <SectionLabel label={t("agent.runnerTitle")} />
      <FieldHelp style={{ marginTop: -6, marginBottom: 14 }}>
        {t("agent.runnerHint")}
      </FieldHelp>

      <LGroup>
        <LRow>
          <Tile sm icon="robot" tone={on ? "accent" : "muted"} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T step="sm" ellipsis>
              {t("agent.runnerClaudeCode")}
            </T>
            <T step="12" tone="text3" numberOfLines={3}>
              {t("agent.runnerClaudeCodeDesc")}
            </T>
          </View>
          {saving ? (
            <AppSpinner size="sm" variant="muted" />
          ) : (
            <Switch on={on} disabled={saving || !agentId} onToggle={toggle} />
          )}
        </LRow>
      </LGroup>

      {on ? (
        <T step="12" tone="text3" style={{ marginTop: 10 }}>
          {t("agent.runnerActiveWarning")}
        </T>
      ) : null}
    </View>
  )
}
