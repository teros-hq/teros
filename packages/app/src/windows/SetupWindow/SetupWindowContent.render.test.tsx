import type { SetupStatus } from '@teros/shared'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const status = vi.fn()
const telemetry = vi.fn()
vi.mock('../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { status, telemetry } }),
}))

function fakePage(name: string) {
  return {
    default: ({ onBack }: { onBack: () => void }) => (
      <button type="button" data-testid={`fake-${name}-back`} onClick={onBack}>
        {name}
      </button>
    ),
  }
}
vi.mock('./pages/MemoryPage', () => fakePage('memory'))
vi.mock('./pages/VoicePage', () => fakePage('voice'))
vi.mock('./pages/MailPage', () => fakePage('mail'))
vi.mock('./pages/PrivacyPage', () => fakePage('privacy'))
vi.mock('./pages/RuntimePage', () => fakePage('runtime'))

import i18n from '../../i18n'
import { useAuthStore } from '../../store/authStore'
import { useSetupStore } from '../../store/setupStore'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { windowRegistry } from '../../services/windowRegistry'
import { useTilingStore } from '../../store/tilingStore'
import { setupWindowDefinition } from './definition'
import { SetupWindowContent } from './SetupWindowContent'

function SetupHost() {
  const w = useTilingStore((s) => s.windows.w1)
  return w ? <SetupWindowContent windowId="w1" {...(w.props as Record<string, string>)} /> : null
}

function mountWindow(props: Record<string, string> = {}) {
  if (!windowRegistry.get('setup')) windowRegistry.register(setupWindowDefinition)
  windowRegistry.setViewer(() => ({ role: 'admin', edition: 'self-hosted' }) as never)
  useTilingStore.setState({
    windows: {
      w1: { id: 'w1', type: 'setup', props, containerId: 'c1', desktopIndex: 0, hasNotification: false, history: [{ type: 'setup', props }], historyIndex: 0 },
    },
  } as any)
  return renderWithTamagui(<SetupHost />)
}

function req(id: string, level: string, state: string, extra: Record<string, unknown> = {}) {
  return { id, kind: 'feature', title: id, level, who: 'operator', state, source: 'none', ...extra }
}

function statusWith(over: Record<string, string> = {}): SetupStatus {
  const s = (id: string, d: string) => over[id] ?? d
  return {
    edition: 'self-hosted',
    isAdmin: true,
    summary: { ready: 1, total: 1, pendingRecommended: 2 },
    requirements: [
      req('model.default', 'required', s('model.default', 'ready'), { who: 'person' }),
      req('model.background', 'recommended', 'ready', { detail: 'MiniMax · MiniMax-M3' }),
      req('memory', 'recommended', s('memory', 'missing'), { reason: { code: 'memory_not_set' } }),
      req('voice.notes', 'recommended', s('voice.notes', 'missing')),
      req('apps.runtime', 'recommended', s('apps.runtime', 'ready'), {
        source: 'built-in',
        reason: { code: 'runtime_unreachable', params: { detail: 'no answer' } },
      }),
      req('email', 'optional', s('email', 'missing')),
      req('signin.google', 'optional', 'missing'),
      { id: 'app.mca.gmail', kind: 'app', title: 'Gmail', level: 'optional', who: 'operator', state: 'missing', source: 'none' },
    ],
    capabilities: { voiceNotes: false, memory: false, email: false, backgroundModel: true },
  } as unknown as SetupStatus
}

beforeEach(async () => {
  await i18n.changeLanguage('es-ES')
  useAuthStore.setState({ user: { userId: 'u1', role: 'admin', edition: 'self-hosted' } } as any)
  telemetry.mockResolvedValue({ enabled: true, locked: false })
})

afterEach(() => {
  useSetupStore.setState({ status: null, capabilities: null, loading: false } as any)
  useAuthStore.setState({ user: null } as any)
  status.mockReset()
  telemetry.mockReset()
})

describe('Setup summary', () => {
  it('loads with the windows loader, then keeps the same centred column as Profile', async () => {
    let release!: (s: SetupStatus) => void
    status.mockReturnValue(new Promise<SetupStatus>((r) => (release = r)))
    const view = renderWithTamagui(<SetupWindowContent windowId="w1" />)
    expect(view.queryByTestId('setup-page-summary')).toBeNull()
    release(statusWith())
    await waitFor(() => expect(view.getByTestId('setup-row-memory')).toBeTruthy())
    const column = view.getByText('Configuración').closest('[data-fx~="page"]') as HTMLElement
    expect(getComputedStyle(column).maxWidth).toBe('760px')
  })

  it('says Teros is ready when the model works, and counts what is left per section', async () => {
    status.mockResolvedValue(statusWith())
    const view = renderWithTamagui(<SetupWindowContent windowId="w1" />)
    await waitFor(() => expect(view.getByTestId('setup-hero-title')).toBeTruthy())
    expect(view.getByTestId('setup-hero-title').textContent).toBe('Teros está listo para usarse')
    expect(view.getByTestId('setup-counter-required-count').textContent).toBe('0')
    expect(view.getByTestId('setup-counter-recommended-count').textContent).toBe('2')
    expect(view.getByTestId('setup-counter-team-count').textContent).toBe('1')
    expect(view.getByText('Memoria sin activar')).toBeTruthy()
    expect(view.getByText('Notas de voz sin activar')).toBeTruthy()
    expect(view.getByText('Correo sin activar')).toBeTruthy()
    expect(view.getByTestId('setup-row-model.default-now').textContent).toBe('Usando MiniMax-M3 de MiniMax')
    expect(view.getByTestId('setup-row-memory-now').textContent).toBe('Ahora mismo cada conversación empieza de cero.')
    expect(view.getByTestId('setup-row-email-action').textContent).toBe('Configurar')
    expect(view.queryByText('Gmail')).toBeNull()
    await waitFor(() => expect(view.getByTestId('setup-row-privacy-status').textContent).toBe('Funcionando'))
  })

  it('is honest when the model is missing or the app environment fails', async () => {
    status.mockResolvedValue(statusWith({ 'model.default': 'missing' }))
    const a = renderWithTamagui(<SetupWindowContent windowId="w1" />)
    await waitFor(() => expect(a.getByTestId('setup-hero-title').textContent).toBe('Teros todavía no puede responder'))
    expect(a.getByTestId('setup-counter-required-count').textContent).toBe('1')
    a.unmount()
    useSetupStore.setState({ status: null } as any)
    status.mockResolvedValue(statusWith({ 'apps.runtime': 'broken', memory: 'broken' }))
    const b = mountWindow()
    await waitFor(() =>
      expect(b.getByTestId('setup-hero-title').textContent).toBe('Tus agentes responden, pero sus apps no arrancan'),
    )
    expect(b.getByTestId('setup-row-apps.runtime-status').textContent).toBe('No funciona')
    expect(b.queryByTestId('setup-run-apps.runtime')).toBeNull()
    fireEvent.click(b.getByTestId('setup-row-apps.runtime-action'))
    await waitFor(() => expect(b.getByTestId('setup-page-runtime')).toBeTruthy())
    fireEvent.click(await b.findByTestId('fake-runtime-back'))
    await waitFor(() => expect(b.getByTestId('setup-page-summary')).toBeTruthy())
    expect(b.getByText('Memoria no funciona')).toBeTruthy()
    expect(b.getByTestId('setup-row-memory-action').textContent).toBe('Revisar')
  })

  it('opens a detail page and comes back to a summary that shows what the flow changed', async () => {
    status.mockResolvedValueOnce(statusWith()).mockResolvedValue(statusWith({ memory: 'ready' }))
    const view = mountWindow()
    await waitFor(() => expect(view.getByTestId('setup-row-memory-action')).toBeTruthy())
    fireEvent.click(view.getByTestId('setup-row-memory-action'))
    await waitFor(() => expect(view.getByTestId('setup-page-memory')).toBeTruthy())
    fireEvent.click(await view.findByTestId('fake-memory-back'))
    await waitFor(() => expect(view.getByTestId('setup-page-summary')).toBeTruthy())
    expect(status).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(view.getByTestId('setup-counter-recommended-count').textContent).toBe('1'))
    expect(view.getByTestId('setup-row-memory-status').textContent).toBe('Activo')
    expect(view.getByText('Notas de voz sin activar')).toBeTruthy()
  })

  it('pages are entries of the window history, so the tab bar back and forward move between them', async () => {
    status.mockResolvedValue(statusWith())
    const view = mountWindow()
    await waitFor(() => expect(view.getByTestId('setup-row-memory-action')).toBeTruthy())
    fireEvent.click(view.getByTestId('setup-row-memory-action'))
    await waitFor(() => expect(view.getByTestId('setup-page-memory')).toBeTruthy())
    expect(useTilingStore.getState().windows.w1.history).toEqual([
      { type: 'setup', props: {} },
      { type: 'setup', props: { page: 'memory' } },
    ])
    act(() => useTilingStore.getState().navigateBack('w1'))
    await waitFor(() => expect(view.getByTestId('setup-page-summary')).toBeTruthy())
    act(() => useTilingStore.getState().navigateForward('w1'))
    await waitFor(() => expect(view.getByTestId('setup-page-memory')).toBeTruthy())
    fireEvent.click(await view.findByTestId('fake-memory-back'))
    await waitFor(() => expect(view.getByTestId('setup-page-summary')).toBeTruthy())
    expect(useTilingStore.getState().windows.w1.historyIndex).toBe(0)
    expect(useTilingStore.getState().windows.w1.history).toHaveLength(2)
  })

  it('opens on the page of the row it was asked to focus', async () => {
    status.mockResolvedValue(statusWith())
    const view = renderWithTamagui(<SetupWindowContent windowId="w1" focus="voice.notes" />)
    await waitFor(() => expect(view.getByTestId('setup-page-voice')).toBeTruthy())
  })
})
