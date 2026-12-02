/**
 * mca.context7 — shared building blocks
 *
 * TER-281 zero-local-components pattern: this module ONLY exports constants,
 * types, data helpers and props helpers for global primitives. The
 * only exception is `Context7ToolShell`, a compose-only wrapper over
 * `ToolCallCard` that pre-fills defaults — it introduces no visuals of its own.
 *
 * If you find yourself writing a JSX component here, stop: it either goes to
 * `primitives/` (if it is shared across several MCAs) or stays inline in the
 * sub-renderer that needs it.
 */

import type React from 'react';
import type { BadgeVariant, McaStatusType } from '../../primitives';
import { colors as semanticColors, parseOutput, ToolCallCard } from '../../primitives';
import type { ToolCallRendererProps, ToolStatus } from '../../types';

// ────────────────────────────────────────────────────────────────────────────
// Types of structuredContent (mirror of the backend mcas/mca.context7/src/lib/parser.ts)
// ────────────────────────────────────────────────────────────────────────────

export type Reputation = 'High' | 'Medium' | 'Low' | 'Unknown';

export interface LibraryCandidate {
  id: string;
  title: string;
  description: string;
  snippetsCount: number;
  reputation: Reputation;
  benchmarkScore: number;
  versions?: string[];
}

export interface ResolveLibraryOutput {
  libraryName: string;
  query: string;
  candidates: LibraryCandidate[];
  cached: boolean;
  resolvedFrom: 'user' | 'anonymous';
}

export interface DocSnippet {
  title: string;
  source: string;
  description: string;
  code?: string;
  language?: string;
}

export interface GetDocsOutput {
  libraryId: string;
  query: string;
  snippets: DocSnippet[];
  totalReturned: number;
  resolvedFrom: 'user' | 'anonymous';
}

// ────────────────────────────────────────────────────────────────────────────
// Constantes
// ────────────────────────────────────────────────────────────────────────────

/** Human labels per shortToolName. Falls back to automatic humanize if missing. */
export const TOOL_LABELS: Record<string, string> = {
  'resolve-library': 'Resolve library',
  'get-docs': 'Library docs',
  '-health-check': 'Health check',
};

/** Tools whose output justifies auto-expansion when rendered (high signal). */
export const DEFAULT_EXPANDED_TOOLS = new Set<string>(['resolve-library', 'get-docs']);

/** Visual cap for candidate lists (lazy pagination in the future). */
export const LIST_RENDER_CAP = 50;

/** Identity palette derived from the Context7 logo (placeholder today — update
 * when the official icon lands). NOT used for semantic accents —
 * keep the signal in `reputation` and status. */
export const CONTEXT7_BRAND_ACCENT = semanticColors.indigo;

// ────────────────────────────────────────────────────────────────────────────
// Data helpers
// ────────────────────────────────────────────────────────────────────────────

/**
 * Unwraps the `structuredContent` of the MCP tool result. The backend sends
 * `{ content: [{ type, text }], structuredContent: T }` and the frontend receives
 * the serialized JSON. parseOutput does the initial parsing.
 */
export function unwrap<T>(output?: string): T | null {
  if (!output) return null;
  const parsed = parseOutput(output);
  if (parsed && typeof parsed === 'object' && 'structuredContent' in parsed) {
    return (parsed as { structuredContent: T }).structuredContent;
  }
  return parsed as T;
}

export function statusType(status: ToolStatus): McaStatusType {
  return status === 'pending' ? 'running' : status;
}

/** Initials for `IconTile` when there is no library logo. */
export function libraryInitials(title: string): string {
  return title.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || '?';
}

/** Hash-derived accent for each library's `IconTile` — stable visual
 * differentiation per id. It is NOT a semantic signal.
 *
 * Palette built exclusively with semantic colors from the DS:
 * indigo (brand), green, amber, violet, orange. Tailwind blue
 * (#3b82f6) and cyan (#06b6d4) are avoided because they do not belong to the v2 palette. */
export function libraryAccent(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  const palette = [
    semanticColors.indigo,
    semanticColors.green,
    semanticColors.amber,
    semanticColors.violet,
    semanticColors.orange,
  ];
  return palette[Math.abs(h) % palette.length];
}

// ────────────────────────────────────────────────────────────────────────────
// Prop helpers for global primitives
// ────────────────────────────────────────────────────────────────────────────

const REPUTATION_VARIANT: Record<Reputation, BadgeVariant> = {
  High: 'success',
  Medium: 'info',
  Low: 'warning',
  Unknown: 'gray',
};

/**
 * Props for a reputation Badge, or `null` if there is no real signal.
 *
 * The Context7 upstream currently returns `Unknown` for all results
 * (verified in audit TER-312, 2026-04-30 with a valid API key). Showing a
 * gray "Unknown" badge on every candidate is visual noise with no information
 * (color-signal-over-noise) — we omit it. If Context7 starts populating
 * High/Medium/Low in the future, the badge appears automatically.
 *
 * The same pattern applies to `snippetsCount` (always 0 today): the sub-renderer
 * filters `c.snippetsCount > 0` before showing the badge.
 */
export function reputationChipProps(
  rep: Reputation,
): { text: Reputation; variant: BadgeVariant } | null {
  if (rep === 'Unknown') return null;
  return { text: rep, variant: REPUTATION_VARIANT[rep] };
}

/** Pill that warns when the anonymous pool is being used (Context7 without a personal
 * API key). Only appears if `resolvedFrom === 'anonymous'`. */
export function anonymousChipProps(resolvedFrom: 'user' | 'anonymous'): { text: string; variant: BadgeVariant } | null {
  return resolvedFrom === 'anonymous' ? { text: 'anonymous', variant: 'warning' } : null;
}

type ToolHint = 'resolve-library' | 'get-docs' | '-health-check';

/** Generic hint when the error does not match any specific pattern —
 * the agent or the user always has an actionable guide. */
const GENERIC_HINT_BY_TOOL: Record<ToolHint, string> = {
  'resolve-library':
    'Try a different libraryName, or refine with the query parameter (e.g. "react" + "hooks").',
  'get-docs':
    'Verify the libraryId with `resolve-library` first; ensure query is specific to the library.',
  '-health-check': '',
};

/**
 * Enriches a generic error message with a title + actionable hint.
 * Heuristically maps known Context7 patterns to useful remediations
 * (auth/quota/not-found/network). If nothing matches, it falls back to a generic per-tool
 * hint — there is always a visible guide, never a bare string.
 */
export function context7ErrorProps(
  error: string | undefined,
  toolName?: string,
): {
  title: string;
  message: string;
  hint?: string;
} {
  const trimmed = (error ?? '').trim();
  const sep = trimmed.indexOf(': ');
  let title = 'Context7 error';
  let message = trimmed || 'Unknown error';

  if (sep > 0 && sep < 80) {
    title = trimmed.slice(0, sep);
    message = trimmed.slice(sep + 2);
  }

  const specificHint =
    /401|auth|invalid api key/i.test(trimmed)
      ? 'Replace CONTEXT7_API_KEY in user secrets with a valid key from context7.com/dashboard.'
      : /429|rate.?limit|quota/i.test(trimmed)
        ? 'Add CONTEXT7_API_KEY in user secrets to use your own quota (anonymous pool is heavily rate-limited).'
        : /404|not found/i.test(trimmed)
          ? 'Verify the libraryId — use `resolve-library` first to get a valid id.'
          : /timeout|ECONN|fetch failed|unreachable/i.test(trimmed)
            ? 'Network issue reaching context7.com. Retry; check connectivity.'
            : /required/i.test(trimmed)
              ? 'Check the tool parameters — a required field is missing.'
              : undefined;

  const fallback = toolName && toolName in GENERIC_HINT_BY_TOOL
    ? GENERIC_HINT_BY_TOOL[toolName as ToolHint] || undefined
    : undefined;

  return { title, message, hint: specificHint ?? fallback };
}

// ────────────────────────────────────────────────────────────────────────────
// Context7ToolShell — wrapper compose-only sobre ToolCallCard
// ────────────────────────────────────────────────────────────────────────────

interface Context7ToolShellProps {
  toolName: string;
  status: ToolStatus;
  duration?: number;
  appIcon?: string;
  /** Override of the automatic label in TOOL_LABELS. */
  description?: string;
  badge?: React.ReactNode;
  /** Override of default-expand. If omitted, it is derived from DEFAULT_EXPANDED_TOOLS. */
  defaultExpanded?: boolean;
  children?: React.ReactNode;
}

/**
 * Wrapper around `ToolCallCard` that pre-fills Context7-specific
 * defaults (description from the label table, default-expand for high
 * signal tools). Compose-only — it introduces no visuals of its own.
 *
 * Keeps `animateExpand` enabled (signature motion of the v2.1 standard).
 */
export function Context7ToolShell({
  toolName,
  status,
  duration,
  appIcon,
  description,
  badge,
  defaultExpanded,
  children,
}: Context7ToolShellProps): React.ReactNode {
  const label = description ?? TOOL_LABELS[toolName] ?? toolName;
  const expanded = defaultExpanded ?? DEFAULT_EXPANDED_TOOLS.has(toolName);
  return (
    <ToolCallCard
      status={statusType(status)}
      description={label}
      iconUri={appIcon}
      badge={badge}
      defaultExpanded={expanded}
      animateExpand
    >
      {children}
    </ToolCallCard>
  );
}
