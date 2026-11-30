import { buildAppNotConfigured } from '@teros/shared'
import { fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../mca', () => ({
  McaRegistry: { getToolCallRendererByMcpId: () => () => null },
}))
vi.mock('../mca/FormWidget', () => ({ FormWidget: () => null }))
import i18n from '../../i18n'
import { useAuthStore } from '../../store/authStore'
import { useTilingStore } from '../../store/tilingStore'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { AuthPanel } from '../apps/AuthPanel'
import { ToolCallBlock } from '../chat/bubbles/ToolCallBlock'

const GAP = buildAppNotConfigured({
  app: 'Gmail',
  appId: 'app_1',
  mcaId: 'mca.google.gmail',
  missing: [{ id: 'app.mca.google.gmail', title: 'Google OAuth client', who: 'operator', where: 'Agent Apps > Gmail' }],
})

function signIn(role: string) {
  useAuthStore.setState({ user: { userId: 'u1', email: 'a@example.com', role, edition: 'self-hosted' } } as any)
}

describe('APP_NOT_CONFIGURED in the chat', () => {
  it('a failed tool call with the fixed shape draws the setup card, with Open Agent Apps on that app for an admin', async () => {
    await i18n.changeLanguage('en-US')
    signIn('admin')
    const openWindow = vi.fn()
    useTilingStore.setState({ openWindow } as any)
    const { getByText, getByTestId } = renderWithTamagui(
      <ToolCallBlock
        tool={{ toolCallId: 't1', toolName: 'gmail_send', mcaId: 'mca.google.gmail', status: 'failed', error: JSON.stringify(GAP) }}
      />,
    )
    expect(getByTestId('app-setup-card')).toBeTruthy()
    expect(getByText('Gmail · needs setup')).toBeTruthy()
    expect(getByText('Google OAuth client')).toBeTruthy()
    expect(getByText('Nothing was sent.')).toBeTruthy()
    fireEvent.click(getByText('Open Agent Apps'))
    expect(openWindow).toHaveBeenCalledWith('mcas', { focus: 'mca.google.gmail' }, false)
  })

  it('anyone else gets the ask-your-admin line and no Agent Apps button', async () => {
    await i18n.changeLanguage('en-US')
    signIn('user')
    const { getByText, queryByText } = renderWithTamagui(
      <ToolCallBlock tool={{ toolCallId: 't1', toolName: 'gmail_send', status: 'completed', output: JSON.stringify(GAP) }} />,
    )
    expect(getByText('Ask the person who runs this Teros.')).toBeTruthy()
    expect(queryByText('Open Agent Apps')).toBeNull()
    expect(queryByText('Open Setup')).toBeNull()
  })
})

describe('AuthPanel when the app needs operator setup', () => {
  it('shows the note, no error line, and Connect disabled with the same line', async () => {
    await i18n.changeLanguage('en-US')
    const line = i18n.t('setup.gate.appAdminOAuth', { app: 'Gmail' })
    expect(line).toBe('Gmail needs an OAuth client for this Teros. Set it up in Agent Apps > Gmail.')
    const { getAllByText, queryByText, getByTestId } = renderWithTamagui(
      <AuthPanel
        oauth={{ provider: 'OAuth', status: 'error' }}
        onConnect={() => {}}
        systemSetupMessage={line}
        systemSetupBlocksConnect
      />,
    )
    expect(getAllByText(line).length).toBe(2)
    expect(queryByText("Couldn't check the credentials.")).toBeNull()
    expect(getByTestId('auth-connect-reason')).toBeTruthy()
    const connect = getByTestId('auth-connect')
    expect(connect.getAttribute('aria-disabled') === 'true' || connect.hasAttribute('disabled')).toBe(true)
  })
})
