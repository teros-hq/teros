import { render } from '@testing-library/react'
import { Text } from 'react-native'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reportError } from '../lib/observability'
import '../i18n'
import { RootErrorBoundary } from './RootErrorBoundary'

/**
 * TER-418: a React render crash (a throw in any route) unmounts the WHOLE
 * tree and the user sees a blank screen — and Sentry receives nothing,
 * because render errors are NOT caught by window.onerror. The RootErrorBoundary
 * must (a) show an actionable fallback instead of the white screen and (b)
 * report the error to Sentry. This is only visible by rendering for real (harness #131).
 */
vi.mock('../lib/observability', () => ({ reportError: vi.fn() }))

function Boom(): never {
  throw new Error('render boom')
}

describe('RootErrorBoundary (render)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('muestra el fallback y reporta a Sentry cuando un hijo lanza en render', () => {
    // React dumps the captured error to console.error; silence that noise.
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { getByText, getByLabelText } = render(
      <RootErrorBoundary>
        <Boom />
      </RootErrorBoundary>,
    )

    // (a) fallback accionable visible
    expect(getByText('Something went wrong')).toBeTruthy()
    expect(getByLabelText('Reload the app')).toBeTruthy()

    // (b) reported to Sentry with the real error (not a placeholder)
    expect(reportError).toHaveBeenCalledTimes(1)
    const [reportedError] = vi.mocked(reportError).mock.calls[0]
    expect(reportedError).toBeInstanceOf(Error)
    expect((reportedError as Error).message).toBe('render boom')

    consoleSpy.mockRestore()
  })

  it('renderiza los hijos y NO reporta cuando no hay error', () => {
    const { getByText, queryByText } = render(
      <RootErrorBoundary>
        <Text>contenido OK</Text>
      </RootErrorBoundary>,
    )

    expect(getByText('contenido OK')).toBeTruthy()
    expect(queryByText('Something went wrong')).toBeNull()
    expect(reportError).not.toHaveBeenCalled()
  })
})
