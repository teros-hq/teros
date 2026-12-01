import { fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import { EventBubble } from './EventBubble'

/**
 * TER-461 — EventBubble render. Two blocks:
 *
 *  1. `renderMessage` (explicit message, with/without agent badge) — does not depend on i18n.
 *  2. Branches per `eventType` (channel_*, permission_timeout, default): `react-i18next`
 *     is mocked with a deterministic `t` (`key` or `key {json-params}`) to assert
 *     the exact KEY and PARAMETERS without depending on the locale, and `tilingStore`
 *     with an `openWindow` spy to verify the navigation on click.
 *
 * Bug fixed and locked down here (TER-461): `channel_started`/`channel_finished` are emitted
 * with TWO shapes depending on the producer — internal route (`observedChannel*`,
 * message-handler / complete-my-task) and MCA route (`channel*`,
 * mca-event-subscription, raw payload of the `channel:turn_*` topic). The component
 * must be shape-agnostic. Before, each branch read a single shape: `channel_started`
 * was broken for the internal route (empty name + no button) and `channel_finished`
 * had a second dead `if` (unreachable) with hardcoded English in the live branch.
 * The "internal route" (started) and "MCA route" (finished) tests are RED if the fix
 * is reverted.
 */
const h = vi.hoisted(() => {
  const openWindow = vi.fn()
  const t = vi.fn((key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key,
  )
  return { openWindow, t }
})
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: h.t }) }))
vi.mock('../../../store/tilingStore', () => ({
  useTilingStore: (selector: (s: { openWindow: typeof h.openWindow }) => unknown) =>
    selector({ openWindow: h.openWindow }),
}))

beforeEach(() => {
  h.t.mockClear()
  h.openWindow.mockClear()
})

describe('EventBubble — renderMessage', () => {
  it('inserta el nombre del agente como badge y conserva el resto del mensaje', () => {
    const { getByText } = renderWithTamagui(
      <EventBubble
        eventType="task_update"
        eventData={{ message: 'Nira empezó la tarea', agentName: 'Nira', agentAvatar: 'http://x/a.png' }}
        timestamp={new Date(0)}
      />,
    )
    expect(getByText('Nira')).toBeTruthy() // agent badge
    expect(getByText('empezó la tarea')).toBeTruthy() // text after the split by agentName
  })

  it('quita el emoji de cabecera del mensaje', () => {
    const { getByText, queryByText } = renderWithTamagui(
      <EventBubble
        eventType="system_resume"
        eventData={{ message: '🔄 Reanudando conversación' }}
        timestamp={new Date(0)}
      />,
    )
    expect(getByText('Reanudando conversación')).toBeTruthy()
    expect(queryByText(/🔄/)).toBeNull()
  })
})

describe('EventBubble — ramas por tipo de evento (i18n + shape-agnostic)', () => {
  // ---- channel_started ----------------------------------------------------
  it('channel_started (ruta interna observedChannel*): resuelve el nombre y el botón navega al canal', () => {
    const { getByText } = renderWithTamagui(
      <EventBubble
        eventType="channel_started"
        eventData={{ observedChannelId: 'ch_int', observedChannelName: 'Tarea A' }}
        timestamp={new Date(0)}
      />,
    )
    // Before the fix this was undefined (it read missing channelId/channelName) → born red if reverted.
    expect(h.t).toHaveBeenCalledWith('conversation.events.channelStarted', { channel: 'Tarea A' })
    fireEvent.click(getByText('conversation.events.open'))
    expect(h.openWindow).toHaveBeenCalledWith('chat', { channelId: 'ch_int' }, false)
  })

  it('channel_started (ruta MCA channel*): resuelve el nombre desde channelName/channelId', () => {
    renderWithTamagui(
      <EventBubble
        eventType="channel_started"
        eventData={{ channelId: 'ch_mca', channelName: 'Worker' }}
        timestamp={new Date(0)}
      />,
    )
    expect(h.t).toHaveBeenCalledWith('conversation.events.channelStarted', { channel: 'Worker' })
  })

  it('channel_started: oculta el botón open sin id de canal en ningún shape', () => {
    const { queryByText } = renderWithTamagui(
      <EventBubble eventType="channel_started" eventData={{ observedChannelName: 'Sin id' }} timestamp={new Date(0)} />,
    )
    expect(h.t).toHaveBeenCalledWith('conversation.events.channelStarted', { channel: 'Sin id' })
    expect(queryByText('conversation.events.open')).toBeNull()
  })

  // ---- channel_finished ---------------------------------------------------
  it('channel_finished (ruta interna observedChannel*): usa i18n channelFinished y navega', () => {
    const { getByText } = renderWithTamagui(
      <EventBubble
        eventType="channel_finished"
        eventData={{ observedChannelId: 'ch_fin', observedChannelName: 'Tarea B' }}
        timestamp={new Date(0)}
      />,
    )
    // Before the fix the live branch painted a hardcoded "X finished" → it never called channelFinished.
    expect(h.t).toHaveBeenCalledWith('conversation.events.channelFinished', { channel: 'Tarea B' })
    fireEvent.click(getByText('conversation.events.open'))
    expect(h.openWindow).toHaveBeenCalledWith('chat', { channelId: 'ch_fin' }, false)
  })

  it('channel_finished (ruta MCA channel*): resuelve nombre e id desde channel* y navega', () => {
    const { getByText } = renderWithTamagui(
      <EventBubble
        eventType="channel_finished"
        eventData={{ channelId: 'ch_mca2', channelName: 'Sub MCA' }}
        timestamp={new Date(0)}
      />,
    )
    // Before the fix the MCA route fell to the observedChannel* branch (missing fields) → "Sub-channel
    // finished" with no button. Now it resolves channel* → born red if the shape-agnostic is reverted.
    expect(h.t).toHaveBeenCalledWith('conversation.events.channelFinished', { channel: 'Sub MCA' })
    fireEvent.click(getByText('conversation.events.open'))
    expect(h.openWindow).toHaveBeenCalledWith('chat', { channelId: 'ch_mca2' }, false)
  })

  // ---- channel_resolved ---------------------------------------------------
  it('channel_resolved concedido: usa approved con el shortTool y NO denied', () => {
    renderWithTamagui(
      <EventBubble
        eventType="channel_resolved"
        eventData={{ observedChannelName: 'Canal', toolName: 'gmail_send_email', resolution: 'granted' }}
        timestamp={new Date(0)}
      />,
    )
    expect(h.t).toHaveBeenCalledWith('conversation.events.approved', { channel: 'Canal', tool: 'email' })
    expect(h.t).not.toHaveBeenCalledWith('conversation.events.denied', { channel: 'Canal', tool: 'email' })
  })

  it('channel_resolved denegado: usa denied cuando resolution !== granted', () => {
    renderWithTamagui(
      <EventBubble
        eventType="channel_resolved"
        eventData={{ observedChannelName: 'Canal', toolName: 'fs_delete_file', resolution: 'denied' }}
        timestamp={new Date(0)}
      />,
    )
    expect(h.t).toHaveBeenCalledWith('conversation.events.denied', { channel: 'Canal', tool: 'file' })
    expect(h.t).not.toHaveBeenCalledWith('conversation.events.approved', { channel: 'Canal', tool: 'file' })
  })

  // ---- permission_timeout -------------------------------------------------
  it('permission_timeout: muestra el aviso de timeout y autodenied con el shortTool', () => {
    renderWithTamagui(
      <EventBubble eventType="permission_timeout" eventData={{ toolName: 'linear_create_issue' }} timestamp={new Date(0)} />,
    )
    expect(h.t).toHaveBeenCalledWith('conversation.events.permissionTimedOut')
    expect(h.t).toHaveBeenCalledWith('conversation.events.autodenied', { tool: 'issue' })
  })

  it('permission_timeout: el shortTool cae a "tool" sin toolName', () => {
    renderWithTamagui(<EventBubble eventType="permission_timeout" eventData={{}} timestamp={new Date(0)} />)
    expect(h.t).toHaveBeenCalledWith('conversation.events.autodenied', { tool: 'tool' })
  })

  // ---- channel_permission -------------------------------------------------
  it('channel_permission: needsApproval con el canal, tool con shortTool y navega a aprobar', () => {
    const { getByText } = renderWithTamagui(
      <EventBubble
        eventType="channel_permission"
        eventData={{ observedChannelId: 'ch_perm', observedChannelName: 'Obs', toolName: 'slack_post_message' }}
        timestamp={new Date(0)}
      />,
    )
    expect(h.t).toHaveBeenCalledWith('conversation.events.needsApproval', { channel: 'Obs' })
    expect(h.t).toHaveBeenCalledWith('conversation.events.tool', { tool: 'message' })
    fireEvent.click(getByText('conversation.events.goToApprove'))
    expect(h.openWindow).toHaveBeenCalledWith('chat', { channelId: 'ch_perm' }, false)
  })

  // ---- default ------------------------------------------------------------
  it('tipo sin rama propia y sin message/description: cae a systemEvent', () => {
    const { getByText } = renderWithTamagui(
      <EventBubble eventType="reminder" eventData={{}} timestamp={new Date(0)} />,
    )
    expect(getByText('conversation.events.systemEvent')).toBeTruthy()
  })
})
