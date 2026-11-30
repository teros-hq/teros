import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const createAccount = vi.fn(async (input: { email: string }) => ({ userId: 'user_2', email: input.email.toLowerCase(), displayName: 'Bob' }))
vi.mock('../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { createAccount } }),
}))

import i18n from '../../i18n'
import { useAuthStore } from '../../store/authStore'
import { useSetupStore } from '../../store/setupStore'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { CreateAccountPanel } from './CreateAccountPanel'
import { MIN_PASSWORD_LENGTH } from '../../services/passwordRules'

function signIn(role: string, edition: 'self-hosted' | 'cloud', email: boolean) {
  useAuthStore.setState({ user: { userId: 'u1', email: 'a@example.com', role, edition } } as any)
  useSetupStore.setState({ capabilities: { voiceNotes: false, memory: false, email, backgroundModel: true } } as any)
}

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
  useSetupStore.setState({ capabilities: null } as any)
  createAccount.mockClear()
})

describe('create an account in Users', () => {
  it('an admin of a self-hosted install with no email creates one with a name, an email and a password', async () => {
    await i18n.changeLanguage('en-US')
    signIn('admin', 'self-hosted', false)
    const onCreated = vi.fn()
    const view = renderWithTamagui(<CreateAccountPanel onCreated={onCreated} />)
    expect(view.getByText(/cannot sign up by themselves/)).toBeTruthy()
    fireEvent.click(view.getByTestId('users-create-account-open'))
    fireEvent.change(view.getByTestId('create-account-name'), { target: { value: 'Bob' } })
    fireEvent.change(view.getByTestId('create-account-email'), { target: { value: 'Bob@example.com' } })
    fireEvent.change(view.getByTestId('create-account-password'), { target: { value: 'temporary-1' } })
    fireEvent.click(view.getByTestId('create-account-submit'))
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(createAccount).toHaveBeenCalledWith({ displayName: 'Bob', email: 'Bob@example.com', password: 'temporary-1' })
    expect(view.getByText(/Account created for bob@example.com/)).toBeTruthy()
  })

  it('an admin of a self-hosted install with email still creates one, told people can also sign up themselves', async () => {
    await i18n.changeLanguage('en-US')
    signIn('admin', 'self-hosted', true)
    const onCreated = vi.fn()
    const view = renderWithTamagui(<CreateAccountPanel onCreated={onCreated} />)
    expect(view.getByText(/can also sign up by themselves with an email code/)).toBeTruthy()
    expect(view.queryByText(/cannot sign up by themselves/)).toBeNull()
    fireEvent.click(view.getByTestId('users-create-account-open'))
    fireEvent.change(view.getByTestId('create-account-name'), { target: { value: 'Ann' } })
    fireEvent.change(view.getByTestId('create-account-email'), { target: { value: 'ann@example.com' } })
    fireEvent.change(view.getByTestId('create-account-password'), { target: { value: 'temporary-2' } })
    fireEvent.click(view.getByTestId('create-account-submit'))
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(createAccount).toHaveBeenCalledWith({ displayName: 'Ann', email: 'ann@example.com', password: 'temporary-2' })
  })

  it('the form sits in a card and takes the password rule and the show/hide control of the reset screen', async () => {
    await i18n.changeLanguage('en-US')
    signIn('admin', 'self-hosted', false)
    const view = renderWithTamagui(<CreateAccountPanel onCreated={() => {}} />)
    fireEvent.click(view.getByTestId('users-create-account-open'))
    const password = view.getByTestId('create-account-password') as HTMLInputElement
    expect(password.closest('[data-fx~="card"]')).not.toBeNull()
    fireEvent.change(view.getByTestId('create-account-name'), { target: { value: 'Bob' } })
    fireEvent.change(view.getByTestId('create-account-email'), { target: { value: 'bob@example.com' } })
    fireEvent.change(password, { target: { value: 'x'.repeat(MIN_PASSWORD_LENGTH - 1) } })
    expect(view.getByTestId('create-account-submit').getAttribute('aria-disabled')).toBe('true')
    fireEvent.change(password, { target: { value: 'x'.repeat(MIN_PASSWORD_LENGTH) } })
    expect(view.getByTestId('create-account-submit').getAttribute('aria-disabled')).not.toBe('true')
    expect(password.getAttribute('type')).toBe('password')
    fireEvent.click(view.getByTestId('create-account-password-toggle'))
    expect((view.getByTestId('create-account-password') as HTMLInputElement).getAttribute('type')).not.toBe('password')
  })

  it('on a phone the Create account button sits under the note, not beside it', async () => {
    await i18n.changeLanguage('en-US')
    signIn('admin', 'self-hosted', false)
    const width = (w: number) => {
      Object.defineProperty(document.documentElement, 'clientWidth', { value: w, configurable: true })
      window.dispatchEvent(new Event('resize'))
    }
    for (const [w, beside] of [
      [390, false],
      [1440, true],
    ] as const) {
      width(w)
      const view = renderWithTamagui(<CreateAccountPanel onCreated={() => {}} />)
      const note = view.getByText(/cannot sign up by themselves/).parentElement!
      expect(note.contains(view.getByTestId('users-create-account-open'))).toBe(beside)
      view.unmount()
    }
    width(0)
  })

  it('not shown to a non-admin or on cloud, with or without email', () => {
    for (const [role, edition, email] of [
      ['user', 'self-hosted', false],
      ['user', 'self-hosted', true],
      ['admin', 'cloud', false],
      ['admin', 'cloud', true],
    ] as const) {
      signIn(role, edition, email)
      const view = renderWithTamagui(<CreateAccountPanel onCreated={() => {}} />)
      expect(view.queryByTestId('users-create-account')).toBeNull()
      view.unmount()
    }
  })
})
