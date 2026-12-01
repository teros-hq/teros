import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { localStatus: vi.fn(), localInstall: vi.fn(), localCancel: vi.fn(), localRemove: vi.fn(), test: vi.fn(), save: vi.fn(), clear: vi.fn() } }),
}))

import i18n from '../../../i18n'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import VoicePage from './VoicePage'

function at(state: string) {
  window.history.pushState({}, '', `/?setupState=${state}`)
}

afterEach(() => window.history.pushState({}, '', '/'))

const STATES: Array<[string, string, RegExp]> = [
  ['voice-choose', 'voice-page-choose', /¿Dónde quieres que se transcriba\?/],
  ['voice-local', 'voice-page-local', /Instala Whisper/],
  ['voice-local-installing', 'voice-page-local', /Instalando Whisper/],
  ['voice-local-active', 'voice-page-localActive', /Whisper funciona en este ordenador/],
  ['voice-online', 'voice-page-online', /Clave de OpenAI/],
  ['voice-online-eleven', 'voice-page-online', /Clave de ElevenLabs Scribe/],
  ['voice-online-server', 'voice-page-online', /Dirección del servidor/],
  ['voice-online-error', 'voice-page-online', /No hemos podido conectar con tu servidor/],
  ['voice-online-active', 'voice-page-onlineActive', /Notas de voz activadas/],
]

describe('VoicePage states', () => {
  for (const [state, testId, text] of STATES) {
    it(`renders ${state}`, async () => {
      await i18n.changeLanguage('es-ES')
      at(state)
      const { getByTestId, getAllByText } = renderWithTamagui(<VoicePage onBack={() => undefined} onNavigate={() => undefined} />)
      expect(getByTestId(testId)).toBeTruthy()
      expect(getAllByText(text).length).toBeGreaterThan(0)
    })
  }
})
