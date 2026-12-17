import type { DiscoveredApp } from './types';

const CATALOG_CATEGORIES = new Set([
  'productivity',
  'communication',
  'development',
  'system',
  'ai',
  'data',
  'media',
  'design',
  'storage',
  'utility',
  'other',
  'google',
  'microsoft',
  'atlassian',
]);

export function stationCatalogPresentation(app: DiscoveredApp): Record<string, unknown> {
  const p = app.presentation ?? {};
  const name = p.name ?? app.name;
  return {
    name,
    description: p.description ?? `Agent App: ${name}`,
    category: p.category && CATALOG_CATEGORIES.has(p.category) ? p.category : 'other',
    version: app.version,
    ...(p.tagline ? { tagline: p.tagline } : {}),
    ...(p.keywords?.length ? { keywords: p.keywords } : {}),
    ...(p.icon ? { icon: p.icon } : {}),
  };
}
