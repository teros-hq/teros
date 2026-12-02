import type { UiResourceConfig, UiResourceData } from '@teros/mca-sdk';
import type { TreeNode, DetailSection, DetailField } from '@teros/mca-sdk';

/**
 * UI renderers for mca.postiz.
 *
 * Each renderer is bound to a read-only tool via `boundTools` and transforms
 * that tool's raw output into renderable data. Handlers are defensive on
 * purpose: the Postiz API shapes are only partially documented, so every
 * field access goes through small helpers and missing data degrades to an
 * omitted field — rendering must never break a successful tool call.
 */

// --- defensive helpers ------------------------------------------------------

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function truncate(s: string, max: number): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

function firstLine(s: string): string {
  const line = s.split('\n').map((l) => l.trim()).find((l) => l.length > 0);
  return line ?? '';
}

// --- post-calendar (tree) — bound to list-posts ------------------------------

export const postCalendar: UiResourceConfig = {
  name: 'post-calendar',
  description: 'Scheduled and published posts grouped by day, as a calendar tree.',
  boundTools: ['list-posts'],
  handler: async (params) => {
    const posts = Array.isArray(params?.posts) ? params.posts : [];
    const byDay = new Map<string, TreeNode[]>();
    for (const raw of posts) {
      const p = asRecord(raw);
      const id = str(p?.id) || str(p?._id) || 'unknown';
      const date = str(p?.date);
      const day = date.slice(0, 10) || 'unknown';
      const content = str(p?.content) || str(p?.value);
      const integration = asRecord(p?.integration);
      const channel = str(integration?.name) || str(integration?.identifier);
      const state = str(p?.state) || str(p?.type);
      const node: TreeNode = {
        id,
        label: content ? truncate(firstLine(content), 80) : '(no content)',
        badge: state || undefined,
        meta: {
          id,
          date: date || undefined,
          channel: channel || undefined,
        },
      };
      const list = byDay.get(day) ?? [];
      list.push(node);
      byDay.set(day, list);
    }
    const nodes: TreeNode[] = [];
    for (const [day, children] of [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      nodes.push({ id: `day:${day}`, label: day, expanded: true, children });
    }
    if (nodes.length === 0) {
      nodes.push({ id: 'empty', label: 'No posts in this range' });
    }
    return { type: 'tree', title: 'Posts calendar', nodes } satisfies UiResourceData;
  },
};

// --- post-detail (detail) — bound to get-post --------------------------------

function field(label: string, value: unknown, type?: DetailField['type']): DetailField | null {
  if (value === undefined || value === null || value === '') return null;
  const s = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : String(value);
  return { label, value: s, type };
}

export const postDetail: UiResourceConfig = {
  name: 'post-detail',
  description: 'Full detail of one post: overview, content and per-channel copies.',
  boundTools: ['get-post'],
  handler: async (params) => {
    const base = asRecord(params?.post) ?? {};
    const id = str(base.id) || str(base._id);
    const date = str(base.date);
    const state = str(base.state) || str(base.type);
    const sections: DetailSection[] = [];

    const overview: DetailField[] = [];
    const fId = field('ID', id, 'code');
    if (fId) overview.push(fId);
    const fDate = field('Date', date, 'date');
    if (fDate) overview.push(fDate);
    const fState = field('State', state);
    if (fState) overview.push(fState);
    const fCustomer = field('Customer', str(base.customer));
    if (fCustomer) overview.push(fCustomer);
    if (overview.length > 0) sections.push({ title: 'Overview', fields: overview });

    const content = str(base.content) || str(base.value);
    if (content) {
      sections.push({ title: 'Content', fields: [{ label: 'Text', value: content, type: 'markdown' }] });
    }

    const chain = Array.isArray(base.posts) ? base.posts : [];
    for (const raw of chain) {
      const copy = asRecord(raw);
      if (!copy) continue;
      const integration = asRecord(copy.integration);
      const channel = str(integration?.name) || str(integration?.identifier) || 'channel';
      const fields: DetailField[] = [];
      const copyContent = str(copy.content) || str(copy.value);
      if (copyContent) fields.push({ label: 'Content', value: copyContent, type: 'markdown' });
      const media = Array.isArray(copy.image) ? copy.image : Array.isArray(copy.media) ? copy.media : [];
      if (media.length > 0) fields.push({ label: 'Media', value: `${media.length} attachment(s)` });
      const settings = asRecord(copy.settings);
      if (settings) fields.push({ label: 'Settings', value: truncate(JSON.stringify(settings), 120), type: 'code' });
      if (fields.length > 0) sections.push({ title: channel, fields });
    }

    if (sections.length === 0) {
      sections.push({ title: 'Post', fields: [{ label: 'Raw', value: truncate(JSON.stringify(base), 400), type: 'code' }] });
    }

    return {
      type: 'detail',
      title: 'Post',
      subtitle: state || undefined,
      badge: date ? date.slice(0, 10) : undefined,
      sections,
    } satisfies UiResourceData;
  },
};

// --- media-library (tree) — bound to list-media ------------------------------

export const mediaLibrary: UiResourceConfig = {
  name: 'media-library',
  description: 'The media library of the Postiz organization as a browsable tree.',
  boundTools: ['list-media'],
  handler: async (params) => {
    const media = Array.isArray(params?.media) ? params.media : [];
    const nodes: TreeNode[] = media.map((raw, i) => {
      const m = asRecord(raw) ?? {};
      const id = str(m.id) || `item-${i}`;
      const name = str(m.name) || str(m.originalName) || id;
      const createdAt = str(m.createdAt);
      return {
        id,
        label: truncate(name, 80),
        badge: createdAt ? createdAt.slice(0, 10) : undefined,
        meta: { id, path: str(m.path) || undefined },
      };
    });
    if (nodes.length === 0) {
      nodes.push({ id: 'empty', label: 'Media library is empty' });
    }
    return { type: 'tree', title: 'Media library', nodes } satisfies UiResourceData;
  },
};
