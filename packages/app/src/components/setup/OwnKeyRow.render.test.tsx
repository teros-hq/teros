import type { Requirement } from '@teros/shared'
import { fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { test: vi.fn(), save: vi.fn(), clear: vi.fn() } }),
}))
vi.mock('../../config/runtime', () => ({ backendUrl: () => 'https://teros.example.net:10001' }))

import i18n from '../../i18n'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { SetupRowBody } from '../../windows/SetupWindow/SetupRowBody'
import { RequirementList } from './RequirementList'

const OPTIONAL =
  'Optional: each person can use their own key. A key saved here is used by anyone who has not added theirs.'
const REQUIRED = 'Fill in every required field.'

const TWILIO: Requirement = {
  id: 'app.mca.twilio',
  kind: 'app',
  title: 'Twilio',
  level: 'optional',
  who: 'operator',
  state: 'ready',
  source: 'none',
  reason: { code: 'app_own_key_optional' },
  editable: true,
  fields: [
    { key: 'ACCOUNT_SID', label: 'Account SID', secret: false, required: true, isSet: false, value: '' },
    { key: 'AUTH_TOKEN', label: 'Auth token', secret: true, required: true, isSet: false },
  ],
}

const GMAIL: Requirement = {
  id: 'app.mca.google.gmail',
  kind: 'app',
  title: 'Gmail',
  level: 'optional',
  who: 'operator',
  state: 'missing',
  source: 'none',
  reason: { code: 'app_oauth_client', params: { provider: 'Google' } },
  editable: true,
  fields: [
    { key: 'CLIENT_ID', label: 'Client ID', secret: false, required: true, isSet: false, value: '' },
    { key: 'CLIENT_SECRET', label: 'Client secret', secret: true, required: true, isSet: false },
  ],
}

function renderRow(item: Requirement) {
  return renderWithTamagui(
    <RequirementList
      items={[item]}
      expandedId={item.id}
      renderBody={(r) => <SetupRowBody item={r} onSaved={() => {}} />}
    />,
  )
}

describe('the form of an app whose shared key is optional', () => {
  it('says the key is optional and, with the form empty, does not ask for required fields', async () => {
    await i18n.changeLanguage('en-US')
    const { getByText, queryByText, getByTestId } = renderRow(TWILIO)
    expect(getByText(OPTIONAL)).toBeTruthy()
    expect(getByTestId('setup-form-app.mca.twilio')).toBeTruthy()
    expect(queryByText(REQUIRED)).toBeNull()
    expect(getByTestId('setup-save').getAttribute('aria-disabled')).toBe('true')
  })

  it('asks for the fields once the person starts filling the shared key', async () => {
    await i18n.changeLanguage('en-US')
    const { getByText, getByTestId } = renderRow(TWILIO)
    fireEvent.change(getByTestId('setup-field-ACCOUNT_SID'), { target: { value: 'AC1' } })
    expect(getByText(REQUIRED)).toBeTruthy()
    expect(getByTestId('setup-save').getAttribute('aria-disabled')).toBe('true')
  })

  it('leaves the other app rows alone: an app that needs an OAuth client still asks for its fields', async () => {
    await i18n.changeLanguage('en-US')
    const { getByText } = renderRow(GMAIL)
    expect(getByText(REQUIRED)).toBeTruthy()
  })
})
