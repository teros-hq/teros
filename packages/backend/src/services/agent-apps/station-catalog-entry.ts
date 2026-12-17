import { getMcaStaticUrl, getStaticUrl } from '../../utils/static-url';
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

const FALLBACK_ICONS: Record<string, () => string> = {
  'app.teros.core': () => getStaticUrl('agent-apps/app.teros.core.svg'),
  'app.company-os': () => getStaticUrl('agent-apps/app.company-os.svg'),
  'app.teros.datetime': () => getMcaStaticUrl('mca.teros.datetime', 'icon.png'),
  'app.teros.guide': () => getMcaStaticUrl('mca.teros.guide', 'icon.png'),
};

export function stationCatalogPresentation(app: DiscoveredApp): Record<string, unknown> {
  const p = app.presentation ?? {};
  const name = p.name ?? app.name;
  const icon = p.icon ?? FALLBACK_ICONS[app.appId]?.();
  return {
    name,
    description: p.description ?? `Agent App: ${name}`,
    category: p.category && CATALOG_CATEGORIES.has(p.category) ? p.category : 'other',
    version: app.version,
    ...(p.tagline ? { tagline: p.tagline } : {}),
    ...(p.keywords?.length ? { keywords: p.keywords } : {}),
    ...(icon ? { icon } : {}),
  };
}
