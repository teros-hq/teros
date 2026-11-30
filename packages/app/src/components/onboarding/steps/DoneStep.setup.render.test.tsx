import type { SetupStatus } from '@teros/shared'
import { act, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const status = vi.fn()
vi.mock('../../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ send: vi.fn(async () => ({})), setup: { status }, workspace: { listWorkspaces: vi.fn(async () => ({ workspaces: [] })) } }),
}))

import i18n from '../../../i18n'
import { useAuthStore } from '../../../store/authStore'
import { useSetupStore } from '../../../store/setupStore'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import { DoneStep } from './DoneStep'

const STATUS = {
  edition: 'self-hosted',
  summary: { ready: 1, total: 3 },
  requirements: [
    { id: 'memory', kind: 'feature', title: 'Memory', level: 'recommended', who: 'operator', state: 'missing', source: 'none' },
    { id: 'voice.notes', kind: 'feature', title: 'Voice notes', level: 'recommended', who: 'operator', state: 'missing', source: 'none' },
  ],
  capabilities: { voiceNotes: false, memory: false, email: false, backgroundModel: true },
} as unknown as SetupStatus

afterEach(() => {
  useSetupStore.setState({ status: null, capabilities: null, loading: false } as any)
  useAuthStore.setState({ user: null } as any)
  delete (window as any).__TEROS_CONFIG__
})

describe('onboarding done step, setup still pending', () => {
  it('says how many things are left once, and lists them on the nested surface, not as a card in the card', async () => {
    await i18n.changeLanguage('en-US')
    ;(window as any).__TEROS_CONFIG__ = { backendUrl: '', wsUrl: '', edition: 'self-hosted' }
    useAuthStore.setState({ user: { userId: 'u1', role: 'admin', edition: 'self-hosted' } } as any)
    status.mockResolvedValue(STATUS)
    let view!: ReturnType<typeof renderWithTamagui>
    await act(async () => {
      view = renderWithTamagui(
        <DoneStep agentName="Alice" defaultAgentId={null} summaryItems={[]} onFinish={() => {}} setFooterConfig={() => {}} />,
      )
    })
    await waitFor(() => expect(view.getByTestId('onboarding-setup-pending')).toBeTruthy())
    const block = view.getByTestId('onboarding-setup-pending')
    expect(view.getByText('2 more things make Teros better:')).toBeTruthy()
    expect(block.textContent!.split('Memory').length - 1).toBe(1)
    expect(block.textContent!.split('Voice notes').length - 1).toBe(1)
    const group = view.getByTestId('setup-row-memory').parentElement!.parentElement!
    expect(getComputedStyle(group).boxShadow).toBe('none')
  })
})
