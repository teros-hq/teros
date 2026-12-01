import { fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderWithTamagui } from '../test/renderWithTamagui'
import { Avatar } from './Avatar'

/**
 * TER-606 — the initials fallback must also kick in when the image
 * EXISTS but fails to load (404, broken URL), not only when imageUrl is falsy.
 * Without onError the browser painted the broken-image glyph.
 */
describe('Avatar', () => {
  it('renderiza la imagen cuando hay imageUrl válida', () => {
    const { container } = renderWithTamagui(
      <Avatar name="Iria Vega" imageUrl="https://x/iria-avatar.jpg" />,
    )
    const img = container.querySelector('img')
    expect(img).toBeTruthy()
    expect(img?.getAttribute('src')).toBe('https://x/iria-avatar.jpg')
  })

  it('cae a iniciales cuando la imagen falla al cargar (onError)', () => {
    const { container, getByText, queryByText } = renderWithTamagui(
      <Avatar name="Iria Vega" imageUrl="https://x/broken.jpg" />,
    )
    // Before the failure: image present, no initials.
    expect(queryByText('IV')).toBeNull()
    const img = container.querySelector('img')
    expect(img).toBeTruthy()

    fireEvent.error(img as HTMLImageElement)

    // After the failure: initials (first + last word), no broken <img>.
    expect(getByText('IV')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
  })

  it('muestra iniciales directamente cuando no hay imageUrl', () => {
    const { container, getByText } = renderWithTamagui(<Avatar name="Iria Vega" />)
    expect(getByText('IV')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
  })
})
