/**
 * mca.postiz — shared building blocks
 *
 * Patrón TER-281 zero-local-components: este módulo SOLO exporta constantes,
 * tipos, helpers de datos y helpers de props para primitivos globales. La
 * única excepción es `PostizToolShell`, un wrapper compose-only sobre
 * `ToolCallCard`.
 *
 * Identidad de marca por el logo oficial vía `iconUri`; la señal de estado va
 * exclusivamente por `BadgeVariant` + tokens semánticos (green/amber/red).
 */

import type React from 'react';
import type { BadgeVariant, McaStatusType } from '../../primitives';
import { getShortToolName, MAX_ITEMS, parseOutput, ToolCallCard } from '../../primitives';
import type { ToolStatus } from '../../types';

// ────────────────────────────────────────────────────────────────────────────
// Tipos del output (mirror de mcas/mca.postiz/src/tools/*.ts)
// ────────────────────────────────────────────────────────────────────────────

export interface PostizChannel {
  id: string;
  name: string;
  identifier: string;
  picture: string | null;
  disabled: boolean;
  profile: string | null;
  group: { id: string; name: string } | null;
}

export interface ListChannelsOutput {
  total: number;
  channels: PostizChannel[];
}

export interface ListGroupsOutput {
  groups?: Array<{ id: string; name: string }>;
}

export interface MediaItem {
  id: string;
  name: string;
  originalName?: string | null;
  path: string;
  createdAt?: string | null;
}

export interface ListMediaOutput {
  pages: number;
  total: number;
  media: MediaItem[];
}

/** Post crudo de la API de Postiz — campos opcionales a propósito. */
export interface PostizPost {
  id?: string;
  _id?: string;
  date?: string;
  content?: string;
  value?: string;
  state?: string;
  type?: string;
  integration?: { name?: string; identifier?: string } | null;
  image?: unknown[];
  settings?: Record<string, unknown>;
  posts?: PostizPost[];
}

export interface FindSlotOutput {
  date: string | null;
}

export interface IntegrationSettingsOutput {
  rules: string;
  maxLength: number;
  settings: Record<string, unknown>;
  tools: unknown[];
}

export interface HealthCheckOutput {
  status: 'ok' | 'degraded' | 'down' | string;
  issues?: Array<{ code: string; message: string; action?: { description?: string } }>;
  version?: string;
  uptime?: number;
}

// ────────────────────────────────────────────────────────────────────────────
// Constantes
// ────────────────────────────────────────────────────────────────────────────

/** Descripción de cabecera por shortToolName. */
export const TOOL_VERBS: Record<string, string> = {
  'list-channels': 'List channels',
  'list-groups': 'List customer groups',
  'list-media': 'List media library',
  'upload-media': 'Upload media',
  'upload-media-from-url': 'Upload media from URL',
  'media-status': 'Check media status',
  'create-post': 'Create post',
  'list-posts': 'List posts',
  'get-post': 'Get post',
  'delete-post': 'Delete post',
  'find-slot': 'Find next free slot',
  'change-post-status': 'Change post status',
  'get-notifications': 'List notifications',
  'get-analytics': 'Get analytics',
  'get-integration-settings': 'Get channel settings',
  'trigger-integration-tool': 'Run provider tool',
  '-health-check': 'Health check',
};

/**
 * Cards cerradas por defecto (decisión de Pablo, 2026-12-01): el cuerpo solo
 * se ve al expandir. Ninguna tool auto-expande — el set queda vacío a propósito
 * (el shell consulta `DEFAULT_EXPANDED_TOOLS.has(...)`).
 */
export const DEFAULT_EXPANDED_TOOLS = new Set<string>([]);

/** Cap visual para listas (regla renderer-ux-guide §7). */
export const LIST_RENDER_CAP = MAX_ITEMS;

// ────────────────────────────────────────────────────────────────────────────
// Helpers de datos
// ────────────────────────────────────────────────────────────────────────────

/** El backend devuelve datos planos serializados — parseOutput basta. */
export function unwrap<T>(output?: string): T | null {
  if (output == null) return null;
  const parsed = parseOutput<T>(output);
  return typeof parsed === 'string' ? null : parsed;
}

export function statusType(status: ToolStatus): McaStatusType {
  return status === 'pending' ? 'running' : status;
}

/** Primera línea con contenido del post, colapsada y truncada. */
export function postTitle(post: PostizPost | null | undefined, max = 64): string {
  const raw = (post?.content ?? post?.value ?? '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!raw) return '(no content)';
  const one = raw.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Parte día de un ISO datetime (o el valor crudo si no es ISO). */
export function dayOf(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return iso.slice(0, 10);
}

/** Parte hora HH:MM de un ISO datetime. */
export function timeOf(iso: string | null | undefined): string | null {
  if (!iso || iso.length < 16) return null;
  return iso.slice(11, 16);
}

/** Nombre de canal de un post (integration.name || identifier). */
export function channelOf(post: PostizPost | null | undefined): string | null {
  const name = post?.integration?.name;
  if (name) return name;
  return post?.integration?.identifier ?? null;
}

// ────────────────────────────────────────────────────────────────────────────
// Helpers de props para primitivos globales (signal-over-noise)
// ────────────────────────────────────────────────────────────────────────────

/** Badge del estado del post (published/schedule/draft/error/…). */
export function postStateProps(
  state: string | null | undefined,
): { text: string; variant: BadgeVariant } | null {
  if (!state) return null;
  const s = state.toLowerCase();
  const variant: BadgeVariant =
    s === 'published'
      ? 'success'
      : s === 'schedule' || s === 'scheduled'
        ? 'info'
        : s === 'draft'
          ? 'gray'
          : s === 'error'
            ? 'error'
            : 'warning';
  return { text: s, variant };
}

/** Badge del estado de procesado de media. */
export function mediaStatusProps(
  status: string | null | undefined,
): { text: string; variant: BadgeVariant } | null {
  if (!status) return null;
  const s = status.toLowerCase();
  const variant: BadgeVariant =
    s === 'ready' || s === 'uploaded' || s === 'done'
      ? 'success'
      : s === 'processing' || s === 'pending'
        ? 'warning'
        : s === 'error' || s === 'failed'
          ? 'error'
          : 'gray';
  return { text: s, variant };
}

/**
 * Enriquece un mensaje de error con title + hint accionable. Mapea los códigos
 * `[CODE]` del backend de la MCA a remediaciones. Nunca un string desnudo.
 */
export function postizErrorProps(
  error: string | undefined,
): { title: string; message: string; hint?: string } {
  const trimmed = (error ?? '').trim();
  const codeMatch = trimmed.match(/^\[([A-Z_]+)\]\s*(.*)$/s);
  const title = codeMatch ? codeMatch[1].replace(/_/g, ' ').toLowerCase() : 'Postiz error';
  const message = codeMatch ? codeMatch[2] : trimmed || 'Unknown error';

  const hint = /AUTH_INVALID|401|invalid api key/i.test(trimmed)
    ? "Add or replace POSTIZ_API_KEY in this app's user secrets — get a key in your Postiz settings."
    : /RATE_LIMITED|rate.?limit|429/i.test(trimmed)
      ? 'Postiz is rate-limiting requests. Retry in a few seconds.'
      : /QUOTA_EXCEEDED|usage|plan/i.test(trimmed)
        ? 'Postiz plan limit reached. Upgrade your Postiz plan or wait for the reset.'
        : /NOT_FOUND|404/i.test(trimmed)
          ? 'That post or media does not exist (or was already deleted).'
          : /BAD_REQUEST|required|invalid|must not be less/i.test(trimmed)
            ? 'Check the tool parameters — a value is missing or malformed.'
            : /DEPENDENCY_UNAVAILABLE|timeout|fetch failed|unreachable/i.test(trimmed)
              ? 'Network issue reaching api.postiz.com. Retry shortly.'
              : undefined;

  return { title, message, hint };
}

// ────────────────────────────────────────────────────────────────────────────
// PostizToolShell — wrapper compose-only sobre ToolCallCard
// ────────────────────────────────────────────────────────────────────────────

interface PostizToolShellProps {
  toolName: string;
  status: ToolStatus;
  appIcon?: string;
  /** Description estática del tool call. */
  description: string;
  badge?: React.ReactNode;
  defaultExpanded?: boolean;
  children?: React.ReactNode;
}

export function PostizToolShell({
  toolName,
  status,
  appIcon,
  description,
  badge,
  defaultExpanded,
  children,
}: PostizToolShellProps): React.ReactNode {
  const expanded = defaultExpanded ?? DEFAULT_EXPANDED_TOOLS.has(getShortToolName(toolName));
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
