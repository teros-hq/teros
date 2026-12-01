/**
 * TaskStatusBadge — colored badge for a Kanban task's status.
 *
 * A task's real status is derived from the slug of its column in Teros (there
 * is no explicit `status` field). The backend handlers inject `columnSlug`
 * into the shape (see `packages/backend/src/handlers/domains/board/_helpers.ts`)
 * so the Board MCA renderer does not have to cross-reference.
 *
 * Canonical mapping of slugs → variant:
 *   backlog     → gray
 *   todo        → info
 *   in_progress → info (+ `•` indicator if running=true)
 *   blocked     → error
 *   review      → warning
 *   done        → success
 *
 * Other unknown slugs are shown with variant=gray and the slug as label.
 */

import { Badge, type BadgeVariant } from './Badge';

interface SlugConfig {
  label: string;
  variant: BadgeVariant;
}

const SLUG_MAP: Record<string, SlugConfig> = {
  backlog: { label: 'backlog', variant: 'gray' },
  todo: { label: 'todo', variant: 'info' },
  in_progress: { label: 'in progress', variant: 'info' },
  blocked: { label: 'blocked', variant: 'error' },
  review: { label: 'review', variant: 'warning' },
  done: { label: 'done', variant: 'success' },
};

interface TaskStatusBadgeProps {
  /** columnSlug from the backend handler (backlog|todo|in_progress|blocked|review|done|...) */
  slug?: string;
  /** columnName as fallback if the slug is unknown. */
  fallbackLabel?: string;
  /** true = adds a "•" to the label to indicate running (visual pulse). */
  running?: boolean;
  /** true = archived task (overrides to gray with label "archived"). */
  archived?: boolean;
}

export function TaskStatusBadge({ slug, fallbackLabel, running, archived }: TaskStatusBadgeProps) {
  if (archived) {
    return <Badge text="archived" variant="gray" />;
  }

  const mapped = slug ? SLUG_MAP[slug] : undefined;
  const cfg: SlugConfig =
    mapped ?? {
      label: fallbackLabel ?? slug ?? 'unknown',
      variant: 'gray',
    };

  const label = running ? `${cfg.label} •` : cfg.label;
  return <Badge text={label} variant={cfg.variant} />;
}
