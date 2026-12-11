import { afterEach, describe, expect, it } from 'vitest'
import { AddProviderForm, PROVIDER_TYPES } from './AddProviderForm'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { useAuthStore } from '../../store/authStore'
import '../../i18n' // initialize i18next (en-US via mocked expo-localization)

/**
 * Claude subscription sign-in (PCRED-REQ-4) and ChatGPT Codex sign-in
 * (PCRED-REQ-7) are removed from the catalog entirely.
 */
const noop = () => {}

function renderForm() {
  return renderWithTamagui(
    <AddProviderForm
      onAdd={noop}
      onStartOAuth={noop}
      onCompleteOAuth={noop}
      onCancel={noop}
      adding={false}
      completing={false}
      oauthState={null}
    />,
  )
}

describe('AddProviderForm — hidden subscription OAuth providers', () => {
  it('[PCRED-AC-3] Claude subscription sign-in is not in the catalog', () => {
    expect(PROVIDER_TYPES.find((t) => t.id === 'anthropic-oauth')).toBeUndefined()
  })

  it('[PCRED-AC-5] ChatGPT Codex sign-in is not in the catalog', () => {
    expect(PROVIDER_TYPES.find((t) => t.id === 'openai-codex-oauth')).toBeUndefined()
  })

  it('does not offer the hidden subscription OAuth entries in the selection list', () => {
    const { getByText, queryByText } = renderForm()
    // The list renders and shows a visible provider…
    expect(getByText('Anthropic')).toBeTruthy()
    expect(getByText('OpenAI')).toBeTruthy()
    // …but neither hidden subscription entry appears.
    expect(queryByText('Claude Pro/Max')).toBeNull()
    expect(queryByText('ChatGPT Pro/Plus (Codex)')).toBeNull()
  })

  it('still offers the non-hidden OAuth-capable and regular providers', () => {
    const before = useAuthStore.getState().user
    useAuthStore.setState({ user: { edition: 'self-hosted' } } as any)
    const { getByText } = renderForm()
    for (const name of ['OpenRouter', 'Ollama Local', 'Custom (OpenAI-compatible)']) {
      expect(getByText(name)).toBeTruthy()
    }
    useAuthStore.setState({ user: before } as any)
  })
})

describe('AddProviderForm — brand glyphs', () => {
  it('draws the brand glyph of a known provider type in the selection list', () => {
    const { container } = renderForm()
    // The OpenAI mark is an inline SVG path (ProviderIcons); the generic cloud is not.
    const paths = Array.from(container.querySelectorAll('svg path')).map((p) => p.getAttribute('d') ?? '')
    expect(paths.some((d) => d.startsWith('M22.282 9.821'))).toBe(true)
  })
})

describe('AddProviderForm — Teros-hosted provider is cloud-only', () => {
  const initialUser = useAuthStore.getState().user
  afterEach(() => {
    useAuthStore.setState({ user: initialUser } as any)
  })

  it('does not offer Teros on a self-hosted install', () => {
    useAuthStore.setState({ user: { edition: 'self-hosted' } } as any)
    const { queryByText, getByText } = renderForm()
    expect(getByText('Custom (OpenAI-compatible)')).toBeTruthy()
    expect(queryByText('Teros')).toBeNull()
  })

  it('offers Teros on cloud', () => {
    useAuthStore.setState({ user: { edition: 'cloud' } } as any)
    const { getByText } = renderForm()
    expect(getByText('Teros')).toBeTruthy()
  })
})
