/**
 * An Agent App's icon, as Teros shows it on the app's tool cards: the SVG its
 * manifest names (`logoMono`, else `logo`, else the deprecated `icon`), read
 * from the app's files on its Station and handed to the app as a data URI.
 *
 * The app writes that SVG, and the client draws icons inline (to tint them
 * with the card's status), so only plain drawings pass: no scripts, event
 * handlers, styles, foreign content or links out of the document.
 *
 * @spec AAUI-REQ-8
 */

/** Largest icon accepted, in bytes. */
export const MAX_ICON_BYTES = 32 * 1024;

const FORBIDDEN = [
  /<\s*(script|style|foreignObject|iframe|object|embed|image|a|use|animate\w*|set)\b/i,
  /\son[a-z]+\s*=/i,
  /javascript:/i,
  /<!\s*(DOCTYPE|ENTITY)/i,
  /(?:xlink:)?href\s*=\s*["'](?!#)/i,
  /url\s*\(\s*["']?(?!#)/i,
];

/** The manifest's icon path, when it is a relative `.svg` path inside the app. */
export function manifestIconPath(manifest: Record<string, unknown>): string | null {
  for (const key of ['logoMono', 'logo', 'icon'] as const) {
    const value = manifest[key];
    if (typeof value !== 'string') continue;
    const path = value.replace(/^\.\//, '');
    if (!path.endsWith('.svg') || /^[a-z]+:/i.test(path) || path.startsWith('/')) continue;
    if (path.split('/').includes('..')) continue;
    return path;
  }
  return null;
}

/** The SVG as a data URI when it is a plain drawing, else null. */
export function safeSvgIcon(svg: string): string | null {
  const text = svg.trim();
  if (!text || Buffer.byteLength(text) > MAX_ICON_BYTES) return null;
  if (!/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text) || !/<\/svg>\s*$/i.test(text)) return null;
  if (FORBIDDEN.some((re) => re.test(text))) return null;
  return `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;
}
