import type { SetupStatus } from '@teros/shared'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listAllMcas = vi.hoisted(() => vi.fn())
const setupStatus = vi.hoisted(() => vi.fn())
const client = vi.hoisted(() => ({
  isConnected: () => true,
  on: () => {},
  off: () => {},
  app: { listAllMcas: (...a: unknown[]) => listAllMcas(...a), getMcaHealth: async () => ({ health: [] }) },
  setup: {
    status: (...a: unknown[]) => setupStatus(...a),
    test: () => Promise.resolve({ ok: true }),
    save: () => Promise.resolve({}),
    clear: () => Promise.resolve({}),
    telemetry: () =>
      Promise.resolve({ enabled: false, source: 'default', locked: false, lastSentAt: null, lastAccepted: null, report: {} }),
  },
}))
vi.mock('../../services/terosClientSingleton', () => ({ getTerosClient: () => client }))
vi.mock('../../config/runtime', () => ({ backendUrl: () => 'https://teros.example.net:10001' }))

import i18n from '../../i18n'
import { useAuthStore } from '../../store/authStore'
import { useSetupStore } from '../../store/setupStore'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { McasWindow } from './McasWindow'
import { SetupWindowContent } from '../SetupWindow/SetupWindowContent'

const signin = (provider: string, title: string) => ({
  id: `signin.${provider}`,
  kind: 'feature',
  title,
  level: 'optional',
  who: 'operator',
  state: 'missing',
  source: 'none',
  reason: { code: 'signin_not_set' },
  editable: true,
  fields: [
    { key: 'REDIRECT_URI', label: 'Redirect URI', secret: false, required: true, isSet: false, value: '' },
    { key: 'CLIENT_ID', label: 'Client ID', secret: false, required: true, isSet: false, value: '' },
    { key: 'CLIENT_SECRET', label: 'Client secret', secret: true, required: true, isSet: false },
  ],
})

const STATUS = {
  edition: 'self-hosted',
  isAdmin: true,
  summary: { ready: 0, total: 1, pendingRecommended: 0 },
  capabilities: { voiceNotes: false, memory: false, email: false, backgroundModel: false },
  requirements: [
    { id: 'email', kind: 'feature', title: 'Email', level: 'optional', who: 'operator', state: 'missing', source: 'none' },
    signin('google', 'Sign in with Google'),
    signin('github', 'Sign in with GitHub'),
    signin('microsoft', 'Sign in with Microsoft'),
  ],
} as unknown as SetupStatus

function signIn(edition: 'self-hosted' | 'cloud') {
  useAuthStore.setState({ user: { userId: 'u1', role: 'admin', edition } } as any)
}

const tabLogin = () => i18n.t('mca.status.tabLogin')

beforeEach(async () => {
  await i18n.changeLanguage('en-US')
  listAllMcas.mockResolvedValue({ mcas: [] })
  setupStatus.mockResolvedValue(STATUS)
})

afterEach(() => {
  useSetupStore.setState({ status: null, capabilities: null, loading: false } as any)
  useAuthStore.setState({ user: null } as any)
  listAllMcas.mockReset()
  setupStatus.mockReset()
})

describe('Agent Apps Login tab', () => {
  it('self-hosted: a third tab lists the three sign-in rows, says what it is, and opens one page per provider', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindow windowId="w1" />)
    fireEvent.click((await view.findAllByText(tabLogin()))[0])
    const panel = await view.findByTestId('mcas-login')
    expect(panel.textContent).toContain('How people sign in to this Teros.')
    for (const id of ['signin.google', 'signin.github', 'signin.microsoft']) {
      expect(view.getByTestId(`setup-row-${id}`)).toBeTruthy()
    }
    expect(view.queryByTestId('setup-row-email')).toBeNull()
    fireEvent.click(view.getByTestId('setup-row-signin.google-action'))
    await waitFor(() => expect(view.getByTestId('setup-form-signin.google')).toBeTruthy())
    expect(view.queryByTestId('setup-form-signin.github')).toBeNull()
    expect(view.queryByTestId('setup-form-signin.microsoft')).toBeNull()
    expect((view.getByTestId('setup-field-REDIRECT_URI') as HTMLInputElement).value).toBe(
      'https://teros.example.net:10001/auth/google/callback',
    )
    fireEvent.click(view.getByTestId('mcas-signin-back'))
    await waitFor(() => expect(view.getByTestId('mcas-login')).toBeTruthy())
    expect(view.queryByTestId('setup-form-signin.google')).toBeNull()
  })

  it('cloud: no Login tab and no Setup call', async () => {
    signIn('cloud')
    const view = renderWithTamagui(<McasWindow windowId="w1" />)
    await view.findAllByText(i18n.t('mca.status.tabStatus'))
    expect(view.queryByText(tabLogin())).toBeNull()
    expect(setupStatus).not.toHaveBeenCalled()
  })

  it('Setup no longer lists the sign-in rows in Optional', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<SetupWindowContent windowId="w2" />)
    await waitFor(() => expect(view.getByTestId('setup-row-email')).toBeTruthy())
    expect(view.queryByTestId('setup-row-signin.google')).toBeNull()
    expect(view.queryByTestId('setup-row-signin.github')).toBeNull()
    expect(view.queryByTestId('setup-row-signin.microsoft')).toBeNull()
  })
})
