/**
 * mca.hunter — Tool Call Renderer
 *
 * 100% coverage: every Hunter MCA tool has a dedicated sub-renderer that
 * composes global primitives (TER-281 pattern). The `FallbackRenderer` is
 * dev-only — its appearance signals a bug (tool without a sub-renderer).
 *
 * Covered tools:
 *   - domain-search   → email list with confidence badge
 *   - email-finder    → most likely email + score
 *   - email-verifier  → deliverability status with semantic color
 *   - -health-check   → collapsed header (internal)
 */

import type React from 'react';
import { Badge, getShortToolName, ToolCallCard } from '../primitives';
import type { ToolCallRendererProps } from '../types';
import { withPermissionSupport } from '../withPermissionSupport';
import { DomainSearchRenderer } from './hunter/DomainSearchRenderer';
import { EmailFinderRenderer } from './hunter/EmailFinderRenderer';
import { EmailVerifierRenderer } from './hunter/EmailVerifierRenderer';
import { HealthCheckRenderer } from './hunter/HealthCheckRenderer';
import { statusType, TOOL_VERBS } from './hunter/shared';

const RENDERERS: Record<string, React.ComponentType<ToolCallRendererProps>> = {
  'domain-search': DomainSearchRenderer,
  'email-finder': EmailFinderRenderer,
  'email-verifier': EmailVerifierRenderer,
  '-health-check': HealthCheckRenderer,
};

/** Dev-only — should never render for a known tool. */
function FallbackRenderer({ toolName, status, appIcon }: ToolCallRendererProps) {
  const short = getShortToolName(toolName);
  const badge =
    status === 'completed' ? (
      <Badge text="done" variant="success" />
    ) : status === 'failed' ? (
      <Badge text="failed" variant="error" />
    ) : null;
  return (
    <ToolCallCard
      status={statusType(status)}
      description={TOOL_VERBS[short] ?? short.replace(/-/g, ' ')}
      badge={badge}
      iconUri={appIcon}
    />
  );
}

function HunterRendererBase(props: ToolCallRendererProps) {
  const short = getShortToolName(props.toolName);
  const Renderer = RENDERERS[short] || FallbackRenderer;
  return <Renderer {...props} />;
}

export const HunterToolCallRenderer = withPermissionSupport(HunterRendererBase);
export default HunterToolCallRenderer;
