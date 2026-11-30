import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const telemetry = vi.fn()
const setTelemetry = vi.fn()
vi.mock('../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { telemetry, setTelemetry } }),
}))

import i18n from '../../i18n'
import type { TelemetryStatus } from '../../services/SetupApi'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { TelemetryPanel } from './TelemetryPanel'

const ON: TelemetryStatus = {
  enabled: true,
  source: 'default',
  locked: false,
  lastSentAt: null,
  lastAccepted: null,
  report: { schemaVersion: 1, installId: '3f6c1c0e-1111-4222-8333-444455556666' },
}

afterEach(() => {
  telemetry.mockReset()
  setTelemetry.mockReset()
})

// @spec TELEM-AC-12
describe('Setup > Telemetry', () => {
  it('shows the switch on, that nothing was sent yet, and the report on request', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockResolvedValue(ON)
    const view = renderWithTamagui(<TelemetryPanel />)
    await waitFor(() => expect(view.getByTestId('setup-telemetry-switch')).toBeTruthy())
    expect(view.queryByText(i18n.t('setup.telemetry.off'))).toBeNull()
    expect(view.getByText(i18n.t('setup.telemetry.neverSent'))).toBeTruthy()
    expect(view.queryByTestId('setup-telemetry-report')).toBeNull()
    fireEvent.click(view.getByText(i18n.t('setup.telemetry.showReport')))
    expect(view.getByTestId('setup-telemetry-report').textContent).toContain('3f6c1c0e-1111-4222-8333-444455556666')
  })

  it('says when the last report was not delivered', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockResolvedValue({ ...ON, lastSentAt: '2026-12-01T09:14:22.000Z', lastAccepted: false })
    const view = renderWithTamagui(<TelemetryPanel />)
    await waitFor(() => expect(view.getByTestId('setup-telemetry-last')).toBeTruthy())
    expect(view.getByTestId('setup-telemetry-last').textContent).toContain('not delivered')
  })

  it('names the variable and saves nothing while a variable decides', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockResolvedValue({ ...ON, enabled: false, source: 'TEROS_TELEMETRY', locked: true })
    const view = renderWithTamagui(<TelemetryPanel />)
    await waitFor(() => expect(view.getByTestId('setup-telemetry-switch')).toBeTruthy())
    expect(view.getByText(i18n.t('setup.telemetry.lockedOff', { variable: 'TEROS_TELEMETRY' }))).toBeTruthy()
    expect(view.getByText(i18n.t('setup.telemetry.off'))).toBeTruthy()
    const control = view.getByTestId('setup-telemetry-switch').firstElementChild as HTMLElement
    fireEvent.click(control)
    expect(setTelemetry).not.toHaveBeenCalled()
  })

  it('turning the switch off saves it and shows the new state', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockResolvedValue(ON)
    setTelemetry.mockResolvedValue({ ...ON, enabled: false, source: 'setup' })
    const view = renderWithTamagui(<TelemetryPanel />)
    await waitFor(() => expect(view.getByTestId('setup-telemetry-switch')).toBeTruthy())
    fireEvent.click(view.getByTestId('setup-telemetry-switch').firstElementChild as HTMLElement)
    await waitFor(() => expect(setTelemetry).toHaveBeenCalledWith(false))
    await waitFor(() => expect(view.getByText(i18n.t('setup.telemetry.off'))).toBeTruthy())
  })

  it('draws nothing while loading and a notice when the state cannot be read', async () => {
    await i18n.changeLanguage('en-US')
    telemetry.mockRejectedValue(new Error('NOT_AVAILABLE_IN_EDITION'))
    const view = renderWithTamagui(<TelemetryPanel />)
    expect(view.queryByTestId('setup-section-telemetry')).toBeNull()
    await waitFor(() => expect(view.getByText(i18n.t('setup.telemetry.loadFailed'))).toBeTruthy())
  })
})
