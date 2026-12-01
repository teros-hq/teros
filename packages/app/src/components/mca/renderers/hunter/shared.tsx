/**
 * mca.hunter — shared building blocks
 *
 * TER-281 zero-local-components pattern: this module ONLY exports constants,
 * types, data helpers and props helpers for global primitives. The
 * only exception is `HunterToolShell`, a compose-only wrapper over
 * `ToolCallCard`.
 *
 * Brand identity through the official logo via `iconUri`; the status signal goes
 * exclusively through `BadgeVariant` + semantic tokens (green/amber/red). No
 * hardcoded brand accents are used as a semantic signal.
 */

import type React from 'react';
import type { BadgeVariant, McaStatusType } from '../../primitives';
import { parseOutput, ToolCallCard } from '../../primitives';
import type { ToolStatus } from '../../types';

// ────────────────────────────────────────────────────────────────────────────
// Output types (mirror of the backend mcas/mca.hunter/src/tools/*.ts)
// ────────────────────────────────────────────────────────────────────────────

export interface DomainSearchEmail {
  value: string;
  type: string | null;
  confidence: number | null;
  firstName: string | null;
  lastName: string | null;
  position: string | null;
  seniority: string | null;
  department: string | null;
  linkedin: string | null;
  twitter: string | null;
  phoneNumber: string | null;
}

export interface DomainSearchOutput {
  domain: string;
  organization: string | null;
  pattern: string | null;
  webmail: boolean;
  disposable: boolean;
  acceptAll: boolean;
  total: number;
  emails: DomainSearchEmail[];
}

export interface EmailFinderOutput {
  email: string | null;
  score: number | null;
  domain: string;
  firstName: string | null;
  lastName: string | null;
  position: string | null;
  company: string | null;
  linkedin: string | null;
  twitter: string | null;
  phoneNumber: string | null;
  verificationStatus: string | null;
}

export interface EmailVerifierOutput {
  email: string;
  status: string | null;
  result: string | null;
  score: number | null;
  gibberish: boolean;
  disposable: boolean;
  webmail: boolean;
  acceptAll: boolean;
  block: boolean;
  mxRecords: boolean;
  smtpServer: boolean;
  smtpCheck: boolean;
}

export interface HealthCheckOutput {
  status: 'ok' | 'degraded' | 'down' | string;
  issues?: Array<{ code: string; message: string; action?: { description?: string } }>;
  version?: string;
  uptime?: number;
}

// ────────────────────────────────────────────────────────────────────────────
// Constantes + palette oficial
// ────────────────────────────────────────────────────────────────────────────

/** Imperative verbs per shortToolName (the primitive composes the tense). */
export const TOOL_VERBS: Record<string, string> = {
  'domain-search': 'Find emails',
  'email-finder': 'Find email',
  'email-verifier': 'Verify email',
  '-health-check': 'Health check',
};

/** Tools whose output justifies auto-expansion (high signal). */
export const DEFAULT_EXPANDED_TOOLS = new Set<string>([
  'domain-search',
  'email-finder',
  'email-verifier',
]);

/** Visual cap for the domain-search email list. */
export const LIST_RENDER_CAP = 50;

// ────────────────────────────────────────────────────────────────────────────
// Data helpers
// ────────────────────────────────────────────────────────────────────────────

/** The backend returns plain serialized data — parseOutput is enough.
 *  parseOutput (shared) has the signature `(string): T | string | null`: it requires a string
 *  and may return the raw string if it cannot parse. We normalize to `T | null`. */
export function unwrap<T>(output?: string): T | null {
  if (output == null) return null;
  const parsed = parseOutput<T>(output);
  return typeof parsed === 'string' ? null : parsed;
}

export function statusType(status: ToolStatus): McaStatusType {
  return status === 'pending' ? 'running' : status;
}

export function fullName(first: string | null, last: string | null): string {
  return [first, last].filter(Boolean).join(' ').trim();
}

// ────────────────────────────────────────────────────────────────────────────
// Prop helpers for global primitives (signal-over-noise)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Confidence badge (0-100). Green ≥80, amber ≥50, gray <50. `null` if the
 * upstream does not populate the field (noise without info).
 */
export function confidenceChipProps(
  confidence: number | null,
): { text: string; variant: BadgeVariant } | null {
  if (confidence === null || confidence === undefined) return null;
  const variant: BadgeVariant = confidence >= 80 ? 'success' : confidence >= 50 ? 'warning' : 'gray';
  return { text: `${confidence}%`, variant };
}

/** Same as confidence but labeled as "score" (email-finder). */
export function scoreChipProps(score: number | null): { text: string; variant: BadgeVariant } | null {
  if (score === null || score === undefined) return null;
  const variant: BadgeVariant = score >= 80 ? 'success' : score >= 50 ? 'warning' : 'gray';
  return { text: `score ${score}`, variant };
}

/**
 * Maps the email-verifier `result` (deliverable / risky / undeliverable) to
 * a semantic BadgeVariant. Falls back to info for unknown values.
 */
export function verifierResultProps(
  result: string | null,
): { text: string; variant: BadgeVariant } | null {
  if (!result) return null;
  const r = result.toLowerCase();
  const variant: BadgeVariant =
    r === 'deliverable' ? 'success' : r === 'risky' ? 'warning' : r === 'undeliverable' ? 'error' : 'info';
  return { text: result, variant };
}

/** Maps the verifier's `status` (valid/invalid/accept_all/webmail/disposable/unknown). */
export function verifierStatusProps(
  status: string | null,
): { text: string; variant: BadgeVariant } | null {
  if (!status) return null;
  const s = status.toLowerCase();
  const variant: BadgeVariant =
    s === 'valid' ? 'success' : s === 'invalid' ? 'error' : s === 'unknown' ? 'gray' : 'warning';
  return { text: status, variant };
}

/**
 * Boolean technical check (MX / SMTP / SMTP-check): green tick when present,
 * gray cross when absent. Props helper for `Badge` (TER-281 pattern: zero
 * local components in the sub-renderers).
 */
export function checkChipProps(label: string, on: boolean): { text: string; variant: BadgeVariant } {
  return { text: `${on ? '✓' : '✗'} ${label}`, variant: on ? 'success' : 'gray' };
}

/**
 * Enriches an error message with a title + actionable hint. Maps the backend's
 * `[CODE]`s (and heuristic patterns) to remediations. Always leaves a visible
 * guide, never a bare string.
 */
export function hunterErrorProps(
  error: string | undefined,
  toolName?: string,
): { title: string; message: string; hint?: string } {
  const trimmed = (error ?? '').trim();
  // Strip a leading `[CODE]` prefix for the title; keep the literal message.
  const codeMatch = trimmed.match(/^\[([A-Z_]+)\]\s*(.*)$/s);
  const title = codeMatch ? codeMatch[1].replace(/_/g, ' ').toLowerCase() : 'Hunter error';
  const message = codeMatch ? codeMatch[2] : trimmed || 'Unknown error';

  const hint =
    /AUTH_INVALID|401|invalid api key/i.test(trimmed)
      ? 'Add or replace HUNTER_API_KEY in this app\'s user secrets — get a key at hunter.io/api-keys.'
      : /PENDING/i.test(trimmed)
        ? 'Hunter is still verifying this email. Re-run the check in a few seconds.'
        : /QUOTA_EXCEEDED|usage|credit|429/i.test(trimmed)
          ? 'Monthly Hunter usage limit reached. Upgrade your plan or wait for the reset.'
          : /RATE_LIMITED|rate.?limit|403/i.test(trimmed)
            ? 'Hunter is rate-limiting requests. Retry in a few seconds.'
            : /BAD_REQUEST|required|invalid/i.test(trimmed)
              ? 'Check the tool parameters — a value is missing or malformed.'
              : /NOT_FOUND|404/i.test(trimmed)
                ? 'Hunter has no data for that input. Try a different domain or person.'
                : /DEPENDENCY_UNAVAILABLE|timeout|fetch failed|unreachable/i.test(trimmed)
                  ? 'Network issue reaching api.hunter.io. Retry shortly.'
                  : toolName === 'domain-search'
                    ? 'Verify the domain is a real company domain (e.g. "stripe.com").'
                    : undefined;

  return { title, message, hint };
}

// ────────────────────────────────────────────────────────────────────────────
// HunterToolShell — wrapper compose-only sobre ToolCallCard
// ────────────────────────────────────────────────────────────────────────────

interface HunterToolShellProps {
  toolName: string;
  status: ToolStatus;
  appIcon?: string;
  /** Static description of the tool call. */
  description: string;
  badge?: React.ReactNode;
  defaultExpanded?: boolean;
  children?: React.ReactNode;
}

export function HunterToolShell({
  toolName,
  status,
  appIcon,
  description,
  badge,
  defaultExpanded,
  children,
}: HunterToolShellProps): React.ReactNode {
  const expanded = defaultExpanded ?? DEFAULT_EXPANDED_TOOLS.has(toolName);
  return (
    <ToolCallCard
      status={statusType(status)}
      description={description}
      iconUri={appIcon}
      badge={badge}
      defaultExpanded={expanded}
      animateExpand
    >
      {children}
    </ToolCallCard>
  );
}
