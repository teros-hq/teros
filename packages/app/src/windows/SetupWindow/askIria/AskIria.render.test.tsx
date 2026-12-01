import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listAgents = vi.fn()
const createWithMessage = vi.fn()
const listWorkspaces = vi.fn()
vi.mock('../../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({
    agent: { listAgents },
    channel: { createWithMessage },
    workspace: { listWorkspaces },
  }),
}))

import i18n from '../../../i18n'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import { useAuthStore } from '../../../store/authStore'
import { useChatStore } from '../../../store/chatStore'
import { useTilingStore } from '../../../store/tilingStore'
import { useWorkspaceStore } from '../../../store/workspaceStore'
import { AskIria, forgetIria, pickIria, SetupOrigin } from '.'

const AGENTS = [
  { agentId: 'ag_ws', name: 'Bot', fullName: 'Bot', role: '', intro: '', workspaceId: 'ws_1' },
  { agentId: 'ag_iria', name: 'Iria', fullName: 'Iria', role: '', intro: '', avatarUrl: '/iria.png' },
]

const QUESTIONS = [
  { text: '¿Qué me conviene, local u online?', kind: 'explain' as const },
  { text: 'Activa la memoria en este ordenador', kind: 'act' as const },
]

function asRole(role: string) {
  useAuthStore.setState({ user: { userId: 'u1', role } } as never)
}

beforeEach(async () => {
  await i18n.changeLanguage('es-ES')
  forgetIria()
  listAgents.mockResolvedValue({ agents: AGENTS })
  listWorkspaces.mockResolvedValue({ workspaces: [{ workspaceId: 'ws_priv', type: 'private' }] })
  createWithMessage.mockResolvedValue({ channelId: 'ch_1', agentId: 'ag_iria', channel: {} })
  useWorkspaceStore.setState({ activeWorkspaceId: null })
})

afterEach(() => {
  listAgents.mockReset()
  createWithMessage.mockReset()
  listWorkspaces.mockReset()
})

describe('Setup > Ask Iria', () => {
  it('picks the agent without a workspace, preferring the one called Iria', () => {
    expect(pickIria(AGENTS as never)?.agentId).toBe('ag_iria')
    expect(pickIria([AGENTS[0]] as never)).toBeNull()
  })

  it('shows nothing to a member who is not an admin', () => {
    asRole('user')
    const view = renderWithTamagui(<AskIria topic="memory" questions={QUESTIONS} />)
    expect(view.queryByTestId('ask-iria-memory')).toBeNull()
  })

  it('opens a new Iria conversation that starts with the question, from Configuración › Memoria', async () => {
    asRole('admin')
    const openWindow = vi.fn()
    useTilingStore.setState({ openWindow } as never)
    const view = renderWithTamagui(<AskIria topic="memory" questions={QUESTIONS} />)
    expect(view.getByText(QUESTIONS[0].text)).toBeTruthy()
    expect(view.getByLabelText(new RegExp(i18n.t('setup.iria.kind.act', { name: 'Iria' })))).toBeTruthy()
    fireEvent.click(view.getByTestId('ask-iria-memory-0'))
    await waitFor(() => expect(createWithMessage).toHaveBeenCalled())
    expect(createWithMessage).toHaveBeenCalledWith({
      agentId: 'ag_iria',
      content: { type: 'text', text: QUESTIONS[0].text },
      workspaceId: 'ws_priv',
      metadata: { name: QUESTIONS[0].text, setupTopic: 'memory' },
    })
    await waitFor(() => expect(openWindow).toHaveBeenCalled())
    expect(openWindow.mock.calls[0][0]).toBe('chat')
    expect(openWindow.mock.calls[0][1]).toMatchObject({ channelId: 'ch_1', agentId: 'ag_iria' })
    expect(useChatStore.getState().channels.ch_1?.setupTopic).toBe('memory')
  })

  it('says where the conversation came from and goes back to Configuración', () => {
    const openWindow = vi.fn()
    useTilingStore.setState({ openWindow } as never)
    useChatStore.getState().updateChannel('ch_2', { setupTopic: 'mail' })
    const view = renderWithTamagui(<SetupOrigin channelId="ch_2" />)
    expect(view.getByText('Conversación nueva · desde Configuración › Correo')).toBeTruthy()
    fireEvent.click(view.getByText(i18n.t('setup.iria.back')))
    expect(openWindow).toHaveBeenCalledWith('setup', { page: 'mail' }, false)
  })

  it('renders nothing for an ordinary conversation', () => {
    useChatStore.getState().updateChannel('ch_3', { title: 'x' })
    const view = renderWithTamagui(<SetupOrigin channelId="ch_3" />)
    expect(view.queryByTestId('setup-origin')).toBeNull()
  })
})
