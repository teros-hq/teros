import { describe, expect, it } from 'vitest'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import { VideoBubble } from './VideoBubble'

/**
 * TER-461 — VideoBubble (web branch): mounts a native <video> with src/poster/controls.
 * The harness runs as react-native-web (Platform.OS === 'web'), so the real
 * inline player is exercised, not the native fallback.
 */
describe('VideoBubble — render (web)', () => {
  it('monta un <video> con src, poster y controles nativos', () => {
    const { container } = renderWithTamagui(
      <VideoBubble
        url="https://cdn.test/v.mp4"
        thumbnailUrl="https://cdn.test/p.jpg"
        timestamp={new Date(0)}
        showTimestamp={false}
      />,
    )
    const video = container.querySelector('video')
    expect(video).toBeTruthy()
    expect(video?.getAttribute('src')).toBe('https://cdn.test/v.mp4')
    expect(video?.getAttribute('poster')).toBe('https://cdn.test/p.jpg')
    expect(video?.hasAttribute('controls')).toBe(true)
  })

  it('muestra el caption del vídeo', () => {
    const { getByText } = renderWithTamagui(
      <VideoBubble
        url="https://cdn.test/v.mp4"
        caption="clip de demostracion"
        timestamp={new Date(0)}
        showTimestamp={false}
      />,
    )
    expect(getByText(/clip de demostracion/)).toBeTruthy()
  })
})
