import { describe, expect, it } from 'vitest'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import { HtmlBubble } from './HtmlBubble'

/**
 * TER-461 — HtmlBubble render + security.
 *
 * HtmlBubble renders HTML/CSS from a message (UNTRUSTED content, generated
 * by agents/LLM) inside an <iframe srcDoc> with `sandbox="allow-scripts"`.
 * The iframe sandbox isolation is the mitigation: `allow-scripts` WITHOUT
 * `allow-same-origin` lets scripts run in an opaque origin, with no access to the DOM /
 * cookies / storage of the parent document → it cannot do XSS against the app.
 * These tests lock down that invariant: a mutation that adds `allow-same-origin`
 * (sandbox escape) or removes the sandbox turns them red.
 */
describe('HtmlBubble — aislamiento del HTML no confiable', () => {
  const MALICIOUS =
    '<img src=x onerror="window.__pwned = true"><script>window.__pwned = true</script>'

  it('mete el HTML del mensaje en el srcdoc del iframe, nunca en el documento padre', () => {
    const { container } = renderWithTamagui(
      <HtmlBubble html={MALICIOUS} timestamp={new Date(0)} />,
    )
    const iframe = container.querySelector('iframe')
    expect(iframe).not.toBeNull()
    // The HTML goes inside the iframe's srcdoc (sandbox), isolated.
    expect(iframe?.getAttribute('srcdoc')).toContain('onerror')
    // The parent document does NOT contain the live malicious node.
    expect(container.querySelector('img[onerror]')).toBeNull()
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined()
  })

  it('TODO iframe lleva sandbox="allow-scripts" sin allow-same-origin (no escape)', () => {
    const { container } = renderWithTamagui(
      <HtmlBubble html="<p>hola</p>" timestamp={new Date(0)} />,
    )
    const iframes = container.querySelectorAll('iframe')
    expect(iframes.length).toBeGreaterThan(0)
    Array.from(iframes).forEach((f) => {
      const sandbox = f.getAttribute('sandbox')
      expect(sandbox).toBe('allow-scripts')
      expect(sandbox).not.toContain('allow-same-origin')
    })
  })
})
