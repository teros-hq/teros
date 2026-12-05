import type { SetupStatus } from '@teros/shared'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listAllMcas = vi.hoisted(() => vi.fn())
const updateMca = vi.hoisted(() => vi.fn())
const setupStatus = vi.hoisted(() => vi.fn())
const client = vi.hoisted(() => ({
  isConnected: () => true,
  on: () => {},
  off: () => {},
  app: { listAllMcas: (...a: unknown[]) => listAllMcas(...a), updateMca: (...a: unknown[]) => updateMca(...a) },
  setup: {
    status: (...a: unknown[]) => setupStatus(...a),
    test: () => Promise.resolve({ ok: true }),
    save: () => Promise.resolve({}),
    clear: () => Promise.resolve({}),
  },
}))
vi.mock('../../services/terosClientSingleton', () => ({ getTerosClient: () => client }))

import i18n from '../../i18n'
import { useAgentAppsSeenStore } from '../../store/agentAppsSeenStore'
import { useAuthStore } from '../../store/authStore'
import { useSetupStore } from '../../store/setupStore'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { McasWindowContent } from './McasWindowContent'

function mca(mcaId: string, name: string) {
  return {
    mcaId,
    name,
    description: `${name} app`,
    category: 'productivity',
    tools: ['a'],
    status: 'active',
    availability: { enabled: true, multi: false, system: false, hidden: false, role: 'user' },
    systemSecrets: ['CLIENT_ID'],
    userSecrets: [],
  }
}

const STATUS = {
  edition: 'self-hosted',
  isAdmin: true,
  summary: { ready: 0, total: 0, pendingRecommended: 0 },
  capabilities: { voiceNotes: false, memory: false, email: false, backgroundModel: false },
  requirements: [
    {
      id: 'oauth.google',
      kind: 'app',
      title: 'Google apps',
      level: 'optional',
      who: 'operator',
      state: 'missing',
      source: 'none',
      reason: { code: 'app_oauth_client', params: { provider: 'Google' } },
      members: ['mca.google.docs'],
      usedBy: ['Google Docs'],
      editable: true,
      fields: [
        { key: 'CLIENT_ID', label: 'Client ID', secret: false, required: true, isSet: false, value: '' },
        { key: 'CLIENT_SECRET', label: 'Client secret', secret: true, required: true, isSet: false },
      ],
    },
    {
      id: 'app.mca.twilio',
      kind: 'app',
      title: 'Twilio',
      level: 'optional',
      who: 'operator',
      state: 'ready',
      source: 'none',
      reason: { code: 'app_own_key_optional' },
      editable: true,
      fields: [{ key: 'API_KEY', label: 'API key', secret: true, required: true, isSet: true }],
    },
    {
      id: 'signin.google',
      kind: 'feature',
      title: 'Sign in with Google',
      level: 'optional',
      who: 'operator',
      state: 'missing',
      source: 'none',
    },
  ],
} as unknown as SetupStatus

const CATALOG = [mca('mca.google.docs', 'Google Docs'), mca('mca.twilio', 'Twilio'), mca('mca.notes', 'Notes')]

function signIn(edition: 'self-hosted' | 'cloud') {
  useAuthStore.setState({ user: { userId: 'u1', role: 'admin', edition } } as any)
}

beforeEach(async () => {
  await i18n.changeLanguage('en-US')
  listAllMcas.mockResolvedValue({ mcas: CATALOG })
  setupStatus.mockResolvedValue(STATUS)
  updateMca.mockImplementation((_id: string, updates: Record<string, unknown>) =>
    Promise.resolve({ mca: { availability: { ...CATALOG[0].availability, ...updates } } }),
  )
  useAgentAppsSeenStore.setState({ seen: [] })
})

afterEach(() => {
  // Unmount before the stores are reset: a window still mounted when the user is cleared falls back
  // to the tree's default edition and, where that is self-hosted, asks Setup for its status.
  cleanup()
  useSetupStore.setState({ status: null, capabilities: null, loading: false } as any)
  useAuthStore.setState({ user: null } as any)
  listAllMcas.mockReset()
  setupStatus.mockReset()
  updateMca.mockReset()
})

describe('Agent Apps: app setup (self-hosted)', () => {
  it('marks the app that needs setup with a dot and not the configured one', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" />)
    await waitFor(() => expect(view.getByTestId('mca-needs-setup-mca.google.docs')).toBeTruthy())
    expect(view.queryByTestId('mca-needs-setup-mca.twilio')).toBeNull()
    expect(view.queryByTestId('mca-needs-setup-mca.notes')).toBeNull()
  })

  it('the Needs setup filter counts pending apps and shows only them', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" />)
    const chip = await view.findByTestId('mcas-filter-needs-setup')
    expect(chip.textContent).toContain('Needs setup')
    expect(chip.textContent).toContain('1')
    fireEvent.click(chip)
    await waitFor(() => expect(view.queryByTestId('mca-row-mca.twilio')).toBeNull())
    expect(view.getByTestId('mca-row-mca.google.docs')).toBeTruthy()
    expect(view.queryByTestId('mca-row-mca.notes')).toBeNull()
  })

  it('the expanded row of a pending app carries its setup form, found through the shared OAuth row', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" focus="mca.google.docs" />)
    await waitFor(() => expect(view.getByTestId('mca-setup-mca.google.docs')).toBeTruthy())
    expect(view.getByTestId('setup-form-oauth.google')).toBeTruthy()
    expect(view.getByText('Needs an OAuth client from Google.')).toBeTruthy()
    expect(view.queryByTestId('mca-setup-mca.twilio')).toBeNull()
  })

  it('a configured app keeps its form in the row, and an app with no requirement has none', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" />)
    await view.findByTestId('mca-row-mca.twilio')
    fireEvent.click(view.getByText('Twilio'))
    fireEvent.click(view.getByText('Notes'))
    await waitFor(() => expect(view.getByTestId('setup-form-app.mca.twilio')).toBeTruthy())
    expect(view.queryByTestId('mca-setup-mca.notes')).toBeNull()
  })
})

const SWITCH_ON = 'rgb(111, 39, 255)'

function groupOf(view: ReturnType<typeof renderWithTamagui>, mcaId: string): string | null {
  let el: HTMLElement | null = view.getByTestId(`mca-row-${mcaId}`)
  while (el && !el.previousElementSibling?.textContent?.match(/^(System|Admin Only|User|Hidden|Disabled)\d+$/)) {
    el = el.parentElement
  }
  return el?.previousElementSibling?.textContent?.replace(/\d+$/, '') ?? null
}

function openEdit(view: ReturnType<typeof renderWithTamagui>, mcaId: string) {
  const card = view.getByTestId(`mca-row-${mcaId}`)
  fireEvent.click(Array.from(card.querySelectorAll('[role="button"]')).find((b) => b.textContent === 'Edit')!)
}

describe('Agent Apps: an app that needs setup is disabled until it is set up', () => {
  it('sits in the Disabled group with the disabled badge, the others follow their stored value', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" />)
    await waitFor(() => expect(view.getByTestId('mca-needs-setup-mca.google.docs')).toBeTruthy())
    expect(groupOf(view, 'mca.google.docs')).toBe('Disabled')
    expect(groupOf(view, 'mca.twilio')).toBe('User')
    expect(groupOf(view, 'mca.notes')).toBe('User')
    expect(view.getByTestId('mca-row-mca.google.docs').textContent).toContain('disabled')
    expect(view.getByTestId('mca-row-mca.twilio').textContent).not.toContain('disabled')
  })

  it('takes its stored value again once its setup is ready', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" />)
    await waitFor(() => expect(groupOf(view, 'mca.google.docs')).toBe('Disabled'))
    const ready = {
      ...STATUS,
      requirements: STATUS.requirements.map((r) => (r.id === 'oauth.google' ? { ...r, state: 'ready', reason: undefined } : r)),
    }
    useSetupStore.setState({ status: ready } as any)
    await waitFor(() => expect(groupOf(view, 'mca.google.docs')).toBe('User'))
    expect(view.queryByTestId('mca-needs-setup-mca.google.docs')).toBeNull()
  })

  it('an app the admin turned off stays off once set up', async () => {
    signIn('self-hosted')
    const off = mca('mca.google.docs', 'Google Docs')
    off.availability.enabled = false
    listAllMcas.mockResolvedValue({ mcas: [off, CATALOG[1], CATALOG[2]] })
    const view = renderWithTamagui(<McasWindowContent windowId="w1" />)
    await waitFor(() => expect(groupOf(view, 'mca.google.docs')).toBe('Disabled'))
    useSetupStore.setState({ status: { ...STATUS, requirements: [] } } as any)
    await waitFor(() => expect(view.queryByTestId('mca-needs-setup-mca.google.docs')).toBeNull())
    expect(groupOf(view, 'mca.google.docs')).toBe('Disabled')
  })

  it('an own-key app works: no dot, not disabled, its optional form stays in its row with one line', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" focus="mca.twilio" />)
    await waitFor(() => expect(view.getByTestId('setup-form-app.mca.twilio')).toBeTruthy())
    expect(view.queryByTestId('mca-needs-setup-mca.twilio')).toBeNull()
    expect(
      view.getAllByText(
        'Optional: each person can use their own key. A key saved here is used by anyone who has not added theirs.',
      ),
    ).toHaveLength(1)
  })

  it('opening Agent Apps marks the pending apps as seen', async () => {
    signIn('self-hosted')
    renderWithTamagui(<McasWindowContent windowId="w1" />)
    await waitFor(() => expect(useAgentAppsSeenStore.getState().seen).toEqual(['mca.google.docs']))
  })
})

describe('Agent Apps on the cloud', () => {
  it('keeps the stored Enabled value whatever Setup says', async () => {
    signIn('cloud')
    useSetupStore.setState({ status: STATUS } as any)
    const view = renderWithTamagui(<McasWindowContent windowId="w1" />)
    await view.findByTestId('mca-row-mca.google.docs')
    expect(groupOf(view, 'mca.google.docs')).toBe('User')
    expect(view.queryByText('Disabled0')).toBeNull()
    expect(useAgentAppsSeenStore.getState().seen).toEqual([])
  })

  it('asks nothing of Setup and shows no dot, filter or form', async () => {
    signIn('cloud')
    useSetupStore.setState({ status: STATUS } as any)
    const view = renderWithTamagui(<McasWindowContent windowId="w1" focus="mca.google.docs" />)
    await view.findByTestId('mca-row-mca.google.docs')
    expect(setupStatus).not.toHaveBeenCalled()
    expect(view.queryByTestId('mca-needs-setup-mca.google.docs')).toBeNull()
    expect(view.queryByTestId('mcas-filter-needs-setup')).toBeNull()
    expect(view.queryByTestId('mca-setup-mca.google.docs')).toBeNull()
  })
})

describe('Agent Apps: the Enabled switch while an app needs setup', () => {
  it('is drawn off and locked with one line that says why and where', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" focus="mca.google.docs" />)
    const row = await view.findByTestId('mca-setup-mca.google.docs')
    openEdit(view, 'mca.google.docs')
    const reason = await view.findByTestId('mca-edit-enabled-reason')
    expect(reason.textContent).toBe(
      "Off until it is set up. Needs an OAuth client from Google. Save Setup in this app's row and it turns on by itself.",
    )
    expect(view.getAllByTestId('mca-edit-enabled-reason')).toHaveLength(1)
    const enabled = view.getAllByRole('switch')[0]
    expect(enabled.getAttribute('aria-disabled')).toBe('true')
    expect(enabled.style.backgroundColor).not.toBe(SWITCH_ON)
    expect(row).toBeTruthy()
  })

  it('saving the sheet keeps the stored Enabled value', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" focus="mca.google.docs" />)
    await view.findByTestId('mca-setup-mca.google.docs')
    openEdit(view, 'mca.google.docs')
    await view.findByTestId('mca-edit-enabled-reason')
    fireEvent.click(view.getAllByText('Save').at(-1)!)
    await waitFor(() => expect(updateMca).toHaveBeenCalled())
    expect(updateMca.mock.calls[0][1]).toMatchObject({ enabled: true })
  })

  it('says so when the admin had turned the app off', async () => {
    signIn('self-hosted')
    const off = mca('mca.google.docs', 'Google Docs')
    off.availability.enabled = false
    listAllMcas.mockResolvedValue({ mcas: [off] })
    const view = renderWithTamagui(<McasWindowContent windowId="w1" focus="mca.google.docs" />)
    await view.findByTestId('mca-setup-mca.google.docs')
    openEdit(view, 'mca.google.docs')
    const reason = await view.findByTestId('mca-edit-enabled-reason')
    expect(reason.textContent).toBe(
      "Off until it is set up. Needs an OAuth client from Google. Save Setup in this app's row, then you can turn it on here.",
    )
  })

  it('stays free for an app whose setup is ready', async () => {
    signIn('self-hosted')
    const view = renderWithTamagui(<McasWindowContent windowId="w1" focus="mca.twilio" />)
    await view.findByTestId('mca-setup-mca.twilio')
    const card = view.getByTestId('mca-row-mca.twilio')
    fireEvent.click(Array.from(card.querySelectorAll('[role="button"]')).find((b) => b.textContent === 'Edit')!)
    await waitFor(() => expect(view.getAllByRole('switch').length).toBeGreaterThan(0))
    expect(view.queryByTestId('mca-edit-enabled-reason')).toBeNull()
    expect(view.getAllByRole('switch')[0].getAttribute('aria-disabled')).not.toBe('true')
    expect(view.getAllByRole('switch')[0].style.backgroundColor).toBe(SWITCH_ON)
  })
})
