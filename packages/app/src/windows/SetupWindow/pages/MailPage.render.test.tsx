import type { SetupStatus } from '@teros/shared'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const test = vi.fn()
const save = vi.fn()
const clear = vi.fn()
const status = vi.fn()
vi.mock('../../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { test, save, clear, status } }),
}))

import i18n from '../../../i18n'
import { useAuthStore } from '../../../store/authStore'
import { useSetupStore } from '../../../store/setupStore'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import MailPage from './MailPage'

const fields = (over: Record<string, any> = {}) => [
  { key: 'resendApiKey', label: 'Resend API key', secret: true, required: true, isSet: false, ...over.key },
  { key: 'fromEmail', label: 'Sender address', secret: false, required: true, isSet: false, value: '', ...over.from },
  { key: 'fromName', label: 'Sender name', secret: false, required: false, isSet: false, value: 'Teros' },
]

const statusWith = (email: Record<string, any>): SetupStatus =>
  ({
    edition: 'self-hosted',
    summary: { ready: 0, total: 1 },
    requirements: [{ id: 'email', kind: 'feature', title: 'Email', level: 'optional', who: 'operator', source: 'none', ...email }],
  }) as unknown as SetupStatus

const MISSING = statusWith({ state: 'missing', fields: fields() })

function mount(s: SetupStatus) {
  status.mockResolvedValue(s)
  useSetupStore.setState({ status: s, capabilities: null, loading: false } as any)
  return renderWithTamagui(<MailPage onBack={() => {}} onNavigate={() => {}} />)
}

afterEach(() => {
  useSetupStore.setState({ status: null, capabilities: null, loading: false } as any)
  useAuthStore.setState({ user: null } as any)
  for (const m of [test, save, clear, status]) m.mockReset()
})

describe('Setup > Mail', () => {
  it('explains why email matters and starts as not set up, with the send button disabled and a reason', async () => {
    await i18n.changeLanguage('en-US')
    const view = mount(MISSING)
    expect(view.getByText(i18n.t('setup.mail.state.off'))).toBeTruthy()
    expect(view.getByTestId('setup-mail-without')).toBeTruthy()
    expect(view.getByTestId('setup-mail-with')).toBeTruthy()
    expect(view.getByTestId('setup-mail-domain-steps')).toBeTruthy()
    expect(view.getByTestId('setup-mail-send-reason').textContent).toBe(i18n.t('setup.mail.need.key'))
  })

  it('the test-only mode fills the Resend sender and warns', async () => {
    await i18n.changeLanguage('en-US')
    const view = mount(MISSING)
    fireEvent.click(view.getByTestId('setup-mail-mode-test'))
    expect(view.getByTestId('setup-mail-test-warning')).toBeTruthy()
    expect((view.getByTestId('setup-field-fromEmail') as HTMLInputElement).value).toBe('onboarding@resend.dev')
  })

  it('sends the test, then saves and shows the activation', async () => {
    await i18n.changeLanguage('en-US')
    const view = mount(MISSING)
    fireEvent.click(view.getByTestId('setup-mail-mode-test'))
    fireEvent.change(view.getByTestId('setup-field-resendApiKey'), { target: { value: 're_abc' } })
    test.mockResolvedValue({ ok: true, message: 'me@acme.com', ms: 120 })
    save.mockResolvedValue(statusWith({ state: 'ready', source: 'product', detail: 'Resend · Teros <onboarding@resend.dev>', fields: fields({ key: { isSet: true } }) }))
    fireEvent.click(view.getByTestId('setup-mail-send'))
    await waitFor(() => expect(view.getByTestId('setup-mail-sent')).toBeTruthy())
    expect(test).toHaveBeenCalledWith('email', { resendApiKey: 're_abc', fromEmail: 'onboarding@resend.dev', fromName: 'Teros' })
    expect(save).toHaveBeenCalledOnce()
    expect(view.getByTestId('setup-mail-sent').textContent).toContain('me@acme.com')
    expect(view.getByText(i18n.t('setup.mail.state.active'))).toBeTruthy()
  })

  it('a failed test saves nothing and says what to check', async () => {
    await i18n.changeLanguage('en-US')
    const view = mount(MISSING)
    fireEvent.click(view.getByTestId('setup-mail-mode-test'))
    fireEvent.change(view.getByTestId('setup-field-resendApiKey'), { target: { value: 're_bad' } })
    test.mockResolvedValue({ ok: false, message: 'Resend answered HTTP 401: API key is invalid' })
    fireEvent.click(view.getByTestId('setup-mail-send'))
    await waitFor(() => expect(view.getByTestId('setup-mail-failed')).toBeTruthy())
    expect(save).not.toHaveBeenCalled()
    expect(view.getByTestId('setup-mail-failed').textContent).toContain('Nothing was saved')
    expect(view.getByText(i18n.t('setup.mail.state.off'))).toBeTruthy()
  })

  it('shows an active install with its sender, and a key without sender as not working', async () => {
    await i18n.changeLanguage('en-US')
    const active = mount(
      statusWith({ state: 'ready', source: 'product', detail: 'Resend · Teros <t@acme.com>', fields: fields({ key: { isSet: true }, from: { value: 't@acme.com', isSet: true } }) }),
    )
    expect(active.getByText(i18n.t('setup.mail.state.active'))).toBeTruthy()
    expect(active.getByTestId('setup-mail-detail').textContent).toContain('t@acme.com')
    expect(active.getByTestId('setup-mail-clear')).toBeTruthy()
    active.unmount()
    const broken = mount(statusWith({ state: 'broken', fields: fields({ key: { isSet: true } }) }))
    expect(broken.getByText(i18n.t('setup.mail.state.broken'))).toBeTruthy()
    expect(broken.getByTestId('setup-mail-broken')).toBeTruthy()
  })
})
