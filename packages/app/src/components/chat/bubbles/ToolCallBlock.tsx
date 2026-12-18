import { View } from 'react-native';
import { FORM_TOOL_NAME, parseAppNotConfigured, PROXY_TOOL_NAMES, UI_HIDDEN_PROXY_TOOLS } from '@teros/shared';
import { DefaultToolCallRenderer, McaRegistry } from '../../mca';
import { FormWidget } from '../../mca/FormWidget';
import { RunCodeCard } from '../../mca/RunCodeCard';
import { LazyDecisionCard } from '../../decisions/LazyDecisionCard';
import { proposedDecision } from '../../decisions/proposedDecision';
import type { ToolCall } from './types';
import { askedApp } from '../../requests/askedApp';
import { LazyAppRequestCard } from '../../requests/LazyAppRequestCard';
import { RenderBoundary, ToolNotDisplayedNotice, ToolViewFailedNotice } from '../../RenderBoundary';
import { backendUrl } from '../../../config/runtime';
import { AppSetupCard } from '../../setup/AppSetupCard';
import { AgentAppToolCallRenderer } from '../../agent-app-ui/AgentAppToolCallRenderer';

/**
 * Derive the app icon URL from an mcaId.
 * Convention: every MCA ships an icon at /static/mcas/<mcaId>/icon.svg.
 */
function mcaIconUrl(mcaId: string | undefined): string | undefined {
  if (!mcaId) return undefined;
  const base = backendUrl();
  return `${base}/static/mcas/${mcaId}/icon.svg`;
}

/**
 * Format tool call as plain text for copy-paste
 */
export function formatToolCallText(tool: ToolCall): string {
  const lines: string[] = [];
  lines.push(
    `[${tool.toolName}] ${tool.status === 'running' ? '⏳' : tool.status === 'completed' ? '✓' : '✗'}${tool.duration ? ` (${tool.duration}ms)` : ''}`,
  );

  if (tool.input?.command) {
    lines.push(`$ ${tool.input.command}`);
  } else if (tool.input) {
    lines.push(`Input: ${JSON.stringify(tool.input, null, 2)}`);
  }

  if (tool.output && tool.status === 'completed') {
    lines.push(`Output:\n${tool.output.slice(0, 500)}${tool.output.length > 500 ? '...' : ''}`);
  }

  if (tool.error && tool.status === 'failed') {
    lines.push(`Error: ${tool.error}`);
  }

  return lines.join('\n');
}

/**
 * Render a single tool call using the MCA Registry
 *
 * @spec RISO-REQ-1
 * @spec RISO-REQ-2
 * @spec RISO-REQ-3
 * @spec RISO-REQ-4
 * Uses custom renderers for specific MCAs or falls back to default
 * Matching is done by mcaId (not tool name) for consistency across app instances
 * @spec AAUI-REQ-7
 */
export function ToolCallBlock({ tool }: { tool: ToolCall }) {
  // Tool-execution proxy discovery is invisible: list-installed-apps and
  // list-app-tools never render (execute-tool calls arrive already tunneled
  // to the target tool's name backend-side, so they resolve normally below).
  if (UI_HIDDEN_PROXY_TOOLS.includes(tool.toolName)) {
    return null;
  }

  // A question to the person is its card, the same one everywhere (DECI-REQ-8).
  const proposed = tool.status === "completed" ? proposedDecision(tool) : null
  if (proposed) {
    return (
      <RenderBoundary
        kind="tool-card"
        resetKey={proposed.decisionId}
        toolName={tool.toolName}
        fallback={() => <ToolNotDisplayedNotice toolName={tool.toolName} />}
      >
        <View style={{ marginVertical: 8 }}>
          <LazyDecisionCard {...proposed} place="conversation" />
        </View>
      </RenderBoundary>
    )
  }

  // So is the request of an app (PREQ-REQ-6).
  const asked = askedApp(tool)
  if (asked) {
    return (
      <RenderBoundary
        kind="tool-card"
        resetKey={asked.requestId}
        toolName={tool.toolName}
        fallback={() => <ToolNotDisplayedNotice toolName={tool.toolName} />}
      >
        <View style={{ marginVertical: 8 }}>
          <LazyAppRequestCard {...asked} place="conversation" />
        </View>
      </RenderBoundary>
    )
  }

  // A program of the agent: what it looks for, and how many calls it has made.
  if (tool.toolName === PROXY_TOOL_NAMES.runCode) {
    return (
      <RenderBoundary
        kind="tool-card"
        resetKey={`${tool.toolCallId}::${tool.status}`}
        toolName={tool.toolName}
        fallback={() => <ToolNotDisplayedNotice toolName={tool.toolName} />}
      >
        <RunCodeCard tool={tool} />
      </RenderBoundary>
    )
  }

  // Built-in inline form (request-user-input) — no mcaId, so registry matching
  // does not apply; the FormWidget owns every state of this tool's lifecycle.
  const isForm = tool.toolName === FORM_TOOL_NAME;
  const Renderer = isForm
    ? null
    : McaRegistry.getToolCallRendererByMcpId(tool.mcaId, tool.toolName);
  const props = {
    toolCallId: tool.toolCallId,
    toolName: tool.toolName,
    input: tool.input,
    status: tool.status,
    output: tool.output,
    error: tool.error,
    duration: tool.duration,
    attachments: tool.attachments,
    structuredContent: tool.structuredContent,
    appId: tool.appId,
    // `mcaId` is passed as well as being used for the icon: it keys layer 1 of
    // the approval intent ladder — the per-MCA `*-permission-description`
    // overrides (TER-281) that turn "Wants to run" into "Deletes the build
    // directory, cannot be undone". Omitting it left `props.mcaId` undefined in
    // production, so that whole layer could never fire and every tool fell
    // through to the generic description. See primitives/permission-intent.ts.
    mcaId: tool.mcaId,
    appIcon: mcaIconUrl(tool.mcaId),
    permissionRequestId: tool.permissionRequestId,
    irreversible: tool.irreversible,
  };

  const setupGap =
    !isForm && (tool.status === 'failed' || tool.status === 'completed')
      ? parseAppNotConfigured(tool.output) ?? parseAppNotConfigured(tool.error)
      : null;
  if (setupGap) {
    return <AppSetupCard gap={setupGap} />;
  }

  // A failed card is tried again when its call changes status (RISO-REQ-6).
  const resetKey = `${tool.toolCallId}::${tool.status}`;

  return (
    <RenderBoundary
      kind="tool-card"
      resetKey={resetKey}
      mcaId={tool.mcaId}
      toolName={tool.toolName}
      fallback={() => (
        // The default card stands in, and still carries the permission
        // decision (RISO-REQ-2, RISO-REQ-3); if it throws too, one line is
        // left (RISO-REQ-4).
        <RenderBoundary
          kind="default-tool-card"
          resetKey={resetKey}
          mcaId={tool.mcaId}
          toolName={tool.toolName}
          fallback={() => <ToolNotDisplayedNotice toolName={tool.toolName} />}
        >
          <DefaultToolCallRenderer {...props} />
          <ToolViewFailedNotice />
        </RenderBoundary>
      )}
    >
      {Renderer && tool.appId ? (
        // AAUI-REQ-7/8: an Agent App's call gets the app's icon, and the app
        // draws the card when it binds a renderer to the tool and the call
        // left a result; the registry's card stands in otherwise.
        <AgentAppToolCallRenderer {...props} appId={tool.appId} fallback={Renderer} />
      ) : Renderer ? (
        <Renderer {...props} />
      ) : (
        <FormWidget tool={tool} />
      )}
    </RenderBoundary>
  );
}
