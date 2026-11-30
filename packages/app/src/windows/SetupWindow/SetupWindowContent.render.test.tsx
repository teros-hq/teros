import type { SetupStatus } from '@teros/shared'
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const status = vi.fn()
vi.mock('../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { status } }),
}))

import i18n from '../../i18n'
import { useAuthStore } from '../../store/authStore'
import { useSetupStore } from '../../store/setupStore'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { SetupWindowContent } from './SetupWindowContent'

const STATUS = {
  edition: 'self-hosted',
  summary: { ready: 1, total: 1 },
  requirements: [
    { id: 'memory', kind: 'feature', title: 'Memory', level: 'recommended', who: 'operator', state: 'ready', source: 'file' },
    { id: 'app.mca.gmail', kind: 'app', title: 'Gmail', level: 'optional', who: 'operator', state: 'missing', source: 'none' },
    { id: 'app.mca.slack', kind: 'app', title: 'Slack', level: 'optional', who: 'operator', state: 'ready', source: 'product' },
  ],
  capabilities: { voiceNotes: false, memory: true, email: false, backgroundModel: true },
} as unknown as SetupStatus

afterEach(() => {
  useSetupStore.setState({ status: null, capabilities: null, loading: false } as any)
  useAuthStore.setState({ user: null } as any)
  status.mockReset()
})

describe('Setup window frame', () => {
  it('loads with the windows loader, then keeps the same centred column as Profile', async () => {
    await i18n.changeLanguage('en-US')
    useAuthStore.setState({ user: { userId: 'u1', role: 'admin', edition: 'self-hosted' } } as any)
    let release!: (s: SetupStatus) => void
    status.mockReturnValue(new Promise<SetupStatus>((r) => (release = r)))
    const view = renderWithTamagui(<SetupWindowContent windowId="w1" />)
    expect(view.queryByText(i18n.t('setup.title'))).toBeNull()
    release(STATUS)
    await waitFor(() => expect(view.getByTestId('setup-row-memory')).toBeTruthy())
    const column = view.getByText(i18n.t('setup.title')).closest('[data-fx~="page"]') as HTMLElement
    expect(getComputedStyle(column).maxWidth).toBe('760px')
  })

  it('has no Apps section: app setup lives in Agent Apps', async () => {
    await i18n.changeLanguage('en-US')
    useAuthStore.setState({ user: { userId: 'u1', role: 'admin', edition: 'self-hosted' } } as any)
    status.mockResolvedValue(STATUS)
    const view = renderWithTamagui(<SetupWindowContent windowId="w1" focus="app.mca.gmail" />)
    await waitFor(() => expect(view.getByTestId('setup-row-memory')).toBeTruthy())
    expect(view.queryByTestId('setup-section-apps')).toBeNull()
    expect(view.queryByTestId('setup-row-app.mca.gmail')).toBeNull()
    expect(view.queryByTestId('setup-row-app.mca.slack')).toBeNull()
    expect(view.queryByText('Gmail')).toBeNull()
  })
})
