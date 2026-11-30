import type React from 'react';
import type { ToolCallRendererProps } from '../components/mca/types';

export const cloudAutomateRenderers: Record<string, React.ComponentType<ToolCallRendererProps>> = {};

export function executionSkipReason(_e: { skippedBy?: string }): string {
  return 'Skipped';
}
