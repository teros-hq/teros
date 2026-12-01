import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const telemetry = vi.fn()
const setTelemetry = vi.fn()
vi.mock('../../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { telemetry, setTelemetry } }),
}))

import i18n from '../../../i18n'
import type { TelemetryStatus } from '../../../services/SetupApi'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import PrivacyPage from './PrivacyPage'

const ON: TelemetryStatus = {
  enabled: true,
  source: 'default',
  locked: false,
  lastSentAt: null,
  lastAccepted: null,
  report: { schemaVersion: 1, installId: '3f6c1c0e-1111-4222-8333-444455556666' },
}

const mount = () => renderWithTamagui(<PrivacyPage onBack={() => {}} onNavigate={() => {}} />)

afterEach(() => {
  telemetry.mockReset()
  setTelemetry.mockReset()
})

describe('Setup > Privacy', () => {
  it('shows the switch on, the two lists, that nothing was sent yet, and the exact report on request', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockResolvedValue(ON)
    const view = mount()
    await waitFor(() => expect(view.getByTestId('setup-telemetry-switch')).toBeTruthy())
    expect(view.getByText(i18n.t('setup.privacy.state.working'))).toBeTruthy()
    expect(view.getByTestId('setup-privacy-state').textContent).toBe(i18n.t('setup.privacy.on'))
    expect(view.getByTestId('setup-privacy-sent')).toBeTruthy()
    expect(view.getByTestId('setup-privacy-never')).toBeTruthy()
    expect(view.getByText(i18n.t('setup.privacy.ip'))).toBeTruthy()
    expect(view.getByTestId('setup-telemetry-last').textContent).toBe(i18n.t('setup.privacy.last.never'))
    expect(view.queryByTestId('setup-telemetry-report')).toBeNull()
    fireEvent.click(view.getByText(i18n.t('setup.privacy.last.show')))
    expect(view.getByTestId('setup-telemetry-report').textContent).toContain('3f6c1c0e-1111-4222-8333-444455556666')
    expect(view.getByText(i18n.t('setup.privacy.last.exact'))).toBeTruthy()
  })

  it('says when the last report was not delivered and marks it as not working', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockResolvedValue({ ...ON, lastSentAt: '2026-12-01T09:14:22.000Z', lastAccepted: false })
    const view = mount()
    await waitFor(() => expect(view.getByTestId('setup-telemetry-last')).toBeTruthy())
    expect(view.getByTestId('setup-telemetry-last').textContent).toContain('not delivered')
    expect(view.getByText(i18n.t('setup.privacy.state.broken'))).toBeTruthy()
  })

  it('names the variable and saves nothing while a variable decides', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockResolvedValue({ ...ON, enabled: false, source: 'TEROS_TELEMETRY', locked: true })
    const view = mount()
    await waitFor(() => expect(view.getByTestId('setup-telemetry-switch')).toBeTruthy())
    expect(view.getByText(i18n.t('setup.privacy.lockedOff', { variable: 'TEROS_TELEMETRY' }))).toBeTruthy()
    expect(view.getByTestId('setup-privacy-state').textContent).toBe(i18n.t('setup.privacy.off'))
    fireEvent.click(view.getByTestId('setup-telemetry-switch').firstElementChild as HTMLElement)
    expect(setTelemetry).not.toHaveBeenCalled()
  })

  it('turning the switch off saves it and shows the new state', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockResolvedValue(ON)
    setTelemetry.mockResolvedValue({ ...ON, enabled: false, source: 'setup' })
    const view = mount()
    await waitFor(() => expect(view.getByTestId('setup-telemetry-switch')).toBeTruthy())
    fireEvent.click(view.getByTestId('setup-telemetry-switch').firstElementChild as HTMLElement)
    await waitFor(() => expect(setTelemetry).toHaveBeenCalledWith(false))
    await waitFor(() => expect(view.getByTestId('setup-privacy-state').textContent).toBe(i18n.t('setup.privacy.off')))
    expect(view.getByText(i18n.t('setup.privacy.state.off'))).toBeTruthy()
  })

  it('shows a notice when the state cannot be read', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockRejectedValue(new Error('NOT_AVAILABLE_IN_EDITION'))
    const view = mount()
    await waitFor(() => expect(view.getByText(i18n.t('setup.privacy.loadFailed'))).toBeTruthy())
  })
})
