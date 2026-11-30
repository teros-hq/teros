import { FORM_TOOL_NAME, parseAppNotConfigured, UI_HIDDEN_PROXY_TOOLS } from '@teros/shared';
import { DefaultToolCallRenderer, McaRegistry } from '../../mca';
import { FormWidget } from '../../mca/FormWidget';
import type { ToolCall } from './types';
import { RenderBoundary, ToolNotDisplayedNotice, ToolViewFailedNotice } from '../../RenderBoundary';
import { backendUrl } from '../../../config/runtime';
import { AppSetupCard } from '../../setup/AppSetupCard';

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
 */
export function ToolCallBlock({ tool }: { tool: ToolCall }) {
  // Tool-execution proxy discovery is invisible: list-installed-apps and
  // list-app-tools never render (execute-tool calls arrive already tunneled
  // to the target tool's name backend-side, so they resolve normally below).
  if (UI_HIDDEN_PROXY_TOOLS.includes(tool.toolName)) {
    return null;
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
      {Renderer ? <Renderer {...props} /> : <FormWidget tool={tool} />}
    </RenderBoundary>
  );
}
