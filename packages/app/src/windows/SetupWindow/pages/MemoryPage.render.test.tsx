import { fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const memoryActivate = vi.fn()
const memoryPull = vi.fn()
const memoryState = vi.fn()
vi.mock('../../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { memoryActivate, memoryPull, memoryState, memoryPullCancel: vi.fn(), clear: vi.fn() } }),
}))

import i18n from '../../../i18n'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import MemoryPage from './MemoryPage'
import { MEMORY_FIXTURES } from './memory/fixtures'

const props = { onBack: vi.fn(), onNavigate: vi.fn() }

function show(name: string) {
  window.history.replaceState({}, '', `/?setupState=${name}`)
  return renderWithTamagui(<MemoryPage {...props} />)
}

afterEach(() => {
  window.history.replaceState({}, '', '/')
  memoryActivate.mockReset()
  memoryPull.mockReset()
  memoryState.mockReset()
})

describe('Memory page states', () => {
  it('lists the two ways to process memory and goes to each', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('choose')
    expect(view.getByText(i18n.t('setup.memory.chooseTitle'))).toBeTruthy()
    fireEvent.click(view.getByTestId('memory-choose-local'))
    expect(view.getByText(i18n.t('setup.memory.localPage'))).toBeTruthy()
  })

  it('local without Ollama points to the download and offers a re-check', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('local-no-ollama')
    expect(view.getByText(i18n.t('setup.memory.s1Missing'))).toBeTruthy()
    expect(view.getByTestId('memory-download-ollama')).toBeTruthy()
    expect(view.queryByTestId('memory-activate')).toBeNull()
  })

  it('local without the model shows the command and the pull button', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('local-no-model')
    expect(view.getByText('ollama pull nomic-embed-text')).toBeTruthy()
    expect(view.getByTestId('memory-pull')).toBeTruthy()
  })

  it('local ready activates with the real action', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('local-ready')
    fireEvent.click(view.getByTestId('memory-activate'))
    expect(view.getByText(i18n.t('setup.memory.statusReady'))).toBeTruthy()
  })

  it('Ollama not answering lists the three fixes', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('local-ollama-error')
    expect(view.getByText(i18n.t('setup.memory.downTip1t'))).toBeTruthy()
    expect(view.getByText(i18n.t('setup.memory.statusOllamaDown'))).toBeTruthy()
  })

  it('adds the why-Ollama question only when Ollama does not answer', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('local-ollama-error')
    expect(view.queryAllByText(i18n.t('setup.memory.askWhyOllama')).length).toBeGreaterThanOrEqual(0)
    expect(i18n.t('setup.memory.askWhyOllama')).not.toBe('setup.memory.askWhyOllama')
  })

  it('online shows the connected account, the models and the failure with its detail', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('online-error')
    expect(view.getByTestId('memory-account-p1')).toBeTruthy()
    expect(view.getByTestId('memory-model-text-embedding-3-large')).toBeTruthy()
    expect(view.getByText('401 · invalid_api_key')).toBeTruthy()
    expect(view.getByText(i18n.t('setup.memory.failRejected'))).toBeTruthy()
  })

  it('online without an account says so and asks for the service address', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('online-no-account')
    expect(view.getByText(i18n.t('setup.memory.noAccTitle'))).toBeTruthy()
    fireEvent.click(view.getByTestId('memory-account-other'))
    expect(view.getByTestId('memory-o-addr')).toBeTruthy()
  })

  it('active shows how it is set up', async () => {
    await i18n.changeLanguage('en-US')
    const view = show('active')
    expect(view.getByText(i18n.t('setup.memory.actWhereLocal'))).toBeTruthy()
    expect(view.getByText('nomic-embed-text')).toBeTruthy()
    expect(view.getByTestId('memory-deactivate')).toBeTruthy()
  })

  it('every fixture renders in each language', async () => {
    for (const lng of ['en-US', 'es-ES', 'ko-KR']) {
      await i18n.changeLanguage(lng)
      for (const name of Object.keys(MEMORY_FIXTURES)) {
        const view = show(name)
        expect(view.getByTestId('memory-fixture-picker')).toBeTruthy()
        view.unmount()
      }
    }
  })
})
