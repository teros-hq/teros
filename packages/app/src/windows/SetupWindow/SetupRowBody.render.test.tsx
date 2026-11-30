import type { Requirement } from '@teros/shared'
import { fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const test = vi.fn()
vi.mock('../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { test, save: vi.fn(), clear: vi.fn() } }),
}))
vi.mock('../../config/runtime', () => ({ backendUrl: () => 'https://teros.example.net:10001' }))

import i18n from '../../i18n'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { SetupRowBody } from './SetupRowBody'

const EMAIL: Requirement = {
  id: 'email',
  kind: 'feature',
  title: 'Email',
  level: 'optional',
  who: 'operator',
  state: 'missing',
  source: 'none',
  reason: { code: 'email_not_set' },
  editable: true,
  fields: [
    { key: 'resendApiKey', label: 'Resend API key', secret: true, required: true, isSet: false },
    { key: 'fromEmail', label: 'Sender address', secret: false, required: true, isSet: false, value: '' },
    { key: 'fromName', label: 'Sender name', secret: false, required: false, isSet: false, value: 'Teros' },
  ],
}

describe('Setup row bodies', () => {
  it('email: a form with the key and the sender, the steps to get them, and the test result names the inbox', async () => {
    await i18n.changeLanguage('en-US')
    test.mockResolvedValueOnce({ ok: true, message: 'admin@example.org', ms: 120 })
    const { getByText, getByTestId, queryByText, findByText } = renderWithTamagui(
      <SetupRowBody item={EMAIL} onSaved={() => {}} />,
    )
    expect(getByTestId('setup-form-email')).toBeTruthy()
    expect(getByText('Resend API key')).toBeTruthy()
    expect(getByText('Sender address')).toBeTruthy()
    expect(getByText(/In API Keys, create a key that can send/)).toBeTruthy()
    expect(getByText('Open Resend')).toBeTruthy()
    expect(queryByText('This one cannot be set in Teros yet.')).toBeNull()
    fireEvent.change(getByTestId('setup-field-resendApiKey'), { target: { value: 're_1' } })
    fireEvent.change(getByTestId('setup-field-fromEmail'), { target: { value: 'teros@example.org' } })
    fireEvent.click(getByTestId('setup-test'))
    await waitFor(() => expect(test).toHaveBeenCalled())
    expect(test.mock.calls[0][0]).toBe('email')
    expect(await findByText(/Test message sent to admin@example.org/)).toBeTruthy()
  })

  it('a saved secret is entered with the App window control: set, Change, and show/hide', async () => {
    await i18n.changeLanguage('en-US')
    const saved: Requirement = {
      ...EMAIL,
      fields: EMAIL.fields!.map((f) => (f.key === 'resendApiKey' ? { ...f, isSet: true } : f)),
    }
    const { getByText, getByTestId, queryByTestId, container } = renderWithTamagui(
      <SetupRowBody item={saved} onSaved={() => {}} />,
    )
    expect(queryByTestId('setup-field-resendApiKey')).toBeNull()
    expect(container.textContent).toContain('•'.repeat(16))
    fireEvent.click(getByText('Change'))
    const input = getByTestId('setup-field-resendApiKey') as HTMLInputElement
    expect(input.getAttribute('type')).toBe('password')
    const eye = input.parentElement!.querySelector('[role="button"]') as HTMLElement
    fireEvent.click(eye)
    expect((getByTestId('setup-field-resendApiKey') as HTMLInputElement).getAttribute('type')).not.toBe('password')
  })

  it('a label sits on its field with the label spacing the rest of the app uses', async () => {
    await i18n.changeLanguage('en-US')
    const { getByText } = renderWithTamagui(<SetupRowBody item={EMAIL} onSaved={() => {}} />)
    const wrapper = getByText('Sender address').parentElement!.parentElement!
    const style = getComputedStyle(wrapper)
    expect([style.gap, style.rowGap]).not.toContain('6px')
  })

  it('Copy says Copied, and says what to do when the clipboard is not available', async () => {
    await i18n.changeLanguage('en-US')
    const item = {
      id: 'memory',
      kind: 'feature',
      title: 'Memory',
      level: 'recommended',
      who: 'operator',
      state: 'missing',
      source: 'none',
      fix: { kind: 'run', where: 'docker compose up -d qdrant' },
    } as unknown as Requirement
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const view = renderWithTamagui(<SetupRowBody item={item} onSaved={() => {}} />)
    fireEvent.click(view.getByTestId('setup-copy-memory'))
    await waitFor(() => expect(view.getByText('Copied')).toBeTruthy())
    expect(writeText).toHaveBeenCalledWith('docker compose up -d qdrant')
    view.unmount()

    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const offline = renderWithTamagui(<SetupRowBody item={item} onSaved={() => {}} />)
    fireEvent.click(offline.getByTestId('setup-copy-memory'))
    await waitFor(() => expect(offline.getByText(/Clipboard unavailable/)).toBeTruthy())
    expect(offline.queryByText('Copied')).toBeNull()
  })

  it('sign in with Google: the redirect address is the backend this browser uses, with the steps and the console link', async () => {
    await i18n.changeLanguage('en-US')
    const item: Requirement = {
      id: 'signin.google',
      kind: 'feature',
      title: 'Sign in with Google',
      level: 'optional',
      who: 'operator',
      state: 'missing',
      source: 'none',
      editable: true,
      untestable: true,
      fields: [
        { key: 'REDIRECT_URI', label: 'Redirect address', secret: false, required: true, isSet: false, value: '' },
        { key: 'CLIENT_ID', label: 'Client ID', secret: false, required: true, isSet: false, value: '' },
        { key: 'CLIENT_SECRET', label: 'Client secret', secret: true, required: true, isSet: false },
      ],
    }
    const { getByTestId, getByText, queryByTestId } = renderWithTamagui(<SetupRowBody item={item} onSaved={() => {}} />)
    expect((getByTestId('setup-field-REDIRECT_URI') as HTMLInputElement).value).toBe(
      'https://teros.example.net:10001/auth/google/callback',
    )
    expect(getByText(/Under Authorized redirect URIs, add the redirect address below/)).toBeTruthy()
    expect(getByText('Open Google Cloud Console')).toBeTruthy()
    fireEvent.change(getByTestId('setup-field-CLIENT_ID'), { target: { value: 'id-1' } })
    fireEvent.change(getByTestId('setup-field-CLIENT_SECRET'), { target: { value: 's-1' } })
    expect(getByText(/try the button/)).toBeTruthy()
    expect(queryByTestId('setup-test')).toBeNull()
  })

  it('app rows: Google apps get their own steps, other groups the generic steps with their console link', async () => {
    await i18n.changeLanguage('en-US')
    const group = (provider: string, title: string): Requirement => ({
      id: `oauth.${provider}`,
      kind: 'app',
      title,
      level: 'optional',
      who: 'operator',
      state: 'missing',
      source: 'none',
      detail: provider,
      editable: true,
      untestable: true,
      fields: [
        { key: 'REDIRECT_URI', label: 'Redirect address', secret: false, required: true, isSet: false, value: '' },
        { key: 'CLIENT_ID', label: 'Client ID', secret: false, required: true, isSet: false, value: '' },
        { key: 'CLIENT_SECRET', label: 'Client secret', secret: true, required: true, isSet: false },
      ],
    })
    const google = renderWithTamagui(<SetupRowBody item={group('google', 'Google apps')} onSaved={() => {}} />)
    expect((google.getByTestId('setup-field-REDIRECT_URI') as HTMLInputElement).value).toBe(
      'https://teros.example.net:10001/auth/mca/callback',
    )
    expect(google.getByText(/enable the API of each app you will use: Gmail API/)).toBeTruthy()
    expect(google.getByText('Open Google Cloud Console')).toBeTruthy()
    google.unmount()
    const figma = renderWithTamagui(<SetupRowBody item={group('figma', 'Figma apps')} onSaved={() => {}} />)
    expect(figma.getByText(/In Figma's developer console, create an OAuth app/)).toBeTruthy()
    expect(figma.getByText("Open Figma's developer console")).toBeTruthy()
  })

  it('GitHub app (file only): says how to make the GitHub App and what to write, with the restart', async () => {
    await i18n.changeLanguage('en-US')
    const item: Requirement = {
      id: 'app.mca.github',
      kind: 'app',
      title: 'GitHub',
      level: 'optional',
      who: 'operator',
      state: 'missing',
      source: 'none',
      files: ['.secrets/mcas/mca.github/credentials.json'],
    }
    const { getByText } = renderWithTamagui(<SetupRowBody item={item} onSaved={() => {}} />)
    expect(getByText(/GITHUB_APP_PRIVATE_KEY/)).toBeTruthy()
    expect(getByText('Open GitHub Apps')).toBeTruthy()
    expect(getByText(/run sh docker\/stop.sh and then sh docker\/start.sh/)).toBeTruthy()
  })

  it('email: Spanish texts', async () => {
    await i18n.changeLanguage('es-ES')
    const { getByText } = renderWithTamagui(<SetupRowBody item={EMAIL} onSaved={() => {}} />)
    expect(getByText('Clave de API de Resend')).toBeTruthy()
    expect(getByText('Abrir Resend')).toBeTruthy()
    await i18n.changeLanguage('en-US')
  })
})
