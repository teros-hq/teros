import { describe, expect, it } from 'vitest'
import { useColors } from '../../mca/primitives/useColors'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import { Note, type NoteTone } from './Note'

function rgb(hex: string): string {
  const probe = document.createElement('div')
  probe.style.backgroundColor = hex
  return probe.style.backgroundColor
}

function Probe({ tone, out }: { tone: NoteTone; out: { bg?: string; wash?: string; tint?: any } }) {
  const c = useColors()
  out.wash = c.wash
  out.tint = c.tint
  return (
    <div data-testid="note">
      <Note tone={tone} icon="check-circle">
        done
      </Note>
    </div>
  )
}

function backgroundOf(tone: NoteTone) {
  const out: { wash?: string; tint?: any } = {}
  const { container, unmount } = renderWithTamagui(<Probe tone={tone} out={out} />)
  const box = container.querySelector('[data-testid="note"]')!.firstElementChild as HTMLElement
  const bg = getComputedStyle(box).backgroundColor
  unmount()
  return { bg, out }
}

describe('Note tones', () => {
  it('draws "it worked" in the theme green', () => {
    const { bg, out } = backgroundOf('green')
    expect(bg).toBe(rgb(out.tint.g.bg))
    expect(bg).not.toBe(rgb(out.tint.i.bg))
  })

  it('keeps the tones that existed on their own colours', () => {
    const cases: [NoteTone, (o: any) => string][] = [
      ['info', (o) => o.tint.i.bg],
      ['amber', (o) => o.tint.a.bg],
      ['red', (o) => o.tint.r.bg],
      ['neutral', (o) => o.wash],
    ]
    for (const [tone, pick] of cases) {
      const { bg, out } = backgroundOf(tone)
      expect(bg).toBe(rgb(pick(out)))
    }
  })
})
