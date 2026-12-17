/**
 * AAUI-REQ-8: an Agent App's icon reaches its tool cards, and only a plain SVG
 * drawing passes (the client draws it inline).
 * Spec: docs/specs/agent-apps/20261211_agent-app-ui.md
 */
import { describe, expect, it } from 'bun:test';
import { manifestIconPath, MAX_ICON_BYTES, safeSvgIcon } from '../../src/services/agent-apps/app-icon';

const glyph = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><path d="M0 0h8v8H0z"/></svg>';

describe('AAUI-REQ-8 — app icon', () => {
  it('[AAUI-AC-9] picks logoMono, then logo, then icon, only relative SVG paths', () => {
    expect(manifestIconPath({ logo: 'assets/logo.svg', logoMono: 'assets/logo-mono.svg' })).toBe('assets/logo-mono.svg');
    expect(manifestIconPath({ logo: './assets/logo.svg' })).toBe('assets/logo.svg');
    expect(manifestIconPath({ icon: 'icon.png' })).toBeNull();
    expect(manifestIconPath({ logo: 'https://x.test/logo.svg' })).toBeNull();
    expect(manifestIconPath({ logo: '../secrets.svg' })).toBeNull();
    expect(manifestIconPath({ logo: '/etc/logo.svg' })).toBeNull();
  });

  it('[AAUI-AC-9] a plain drawing becomes a data URI', () => {
    const uri = safeSvgIcon(glyph);
    expect(uri?.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(Buffer.from(uri!.split(',')[1]!, 'base64').toString()).toBe(glyph);
  });

  it('[AAUI-AC-9] scripts, handlers, styles, links out and oversized files are refused', () => {
    for (const bad of [
      '<svg><script>alert(1)</script></svg>',
      '<svg onload="alert(1)"><path d="M0 0"/></svg>',
      '<svg><style>*{}</style></svg>',
      '<svg><foreignObject><div/></foreignObject></svg>',
      '<svg><image href="https://x.test/a.png"/></svg>',
      '<svg><path fill="url(https://x.test/p)"/></svg>',
      '<svg><a href="javascript:alert(1)"><path/></a></svg>',
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg/>',
      '<html><svg/></html>',
      `<svg>${' '.repeat(MAX_ICON_BYTES)}</svg>`,
    ]) {
      expect(safeSvgIcon(bad), bad.slice(0, 40)).toBeNull();
    }
  });
});
