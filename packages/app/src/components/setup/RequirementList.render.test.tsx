import type { Requirement } from '@teros/shared'
import { fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { RequirementList } from './RequirementList'

const VOICE: Requirement = {
  id: 'voice.notes',
  kind: 'feature',
  title: 'Voice notes',
  level: 'recommended',
  who: 'operator',
  state: 'missing',
  source: 'none',
  reason: { code: 'voice_no_provider' },
}
const MEMORY: Requirement = {
  id: 'memory',
  kind: 'feature',
  title: 'Memory',
  level: 'recommended',
  who: 'operator',
  state: 'ready',
  source: 'file',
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
}

describe('RequirementList', () => {
  it('draws title, unlocks line, reason and state for each item', async () => {
    await i18n.changeLanguage('en-US')
    const { getByText } = renderWithTamagui(<RequirementList items={[VOICE, MEMORY, GMAIL]} />)
    expect(getByText('Voice notes')).toBeTruthy()
    expect(getByText('Record a note and have it transcribed.')).toBeTruthy()
    expect(getByText('No transcription service is set.')).toBeTruthy()
    expect(getByText('Set in a file on the server')).toBeTruthy()
    expect(getByText('Gmail')).toBeTruthy()
    expect(getByText('Needs an OAuth client from Google.')).toBeTruthy()
    expect(getByText('Ready')).toBeTruthy()
  })

  it('opens the body of the expanded row only', async () => {
    await i18n.changeLanguage('en-US')
    const onToggle = vi.fn()
    const { getByText, queryByText } = renderWithTamagui(
      <RequirementList
        items={[VOICE, MEMORY]}
        expandedId="voice.notes"
        onToggle={onToggle}
        renderBody={(r) => <span>{`body of ${r.id}`}</span>}
      />,
    )
    expect(getByText('body of voice.notes')).toBeTruthy()
    expect(queryByText('body of memory')).toBeNull()
    fireEvent.click(getByText('Memory'))
    expect(onToggle).toHaveBeenCalledWith('memory')
  })

  it('reads Spanish from the locale', async () => {
    await i18n.changeLanguage('es-ES')
    const { getByText } = renderWithTamagui(<RequirementList items={[VOICE]} />)
    expect(getByText('Notas de voz')).toBeTruthy()
    expect(getByText('No hay ningún servicio de transcripción configurado.')).toBeTruthy()
    await i18n.changeLanguage('en-US')
  })

  it('a row shows its state once, from the theme, with its title on the list-row step', async () => {
    await i18n.changeLanguage('en-US')
    const { getByText, getByTestId } = renderWithTamagui(
      <RequirementList items={[MEMORY]} expandedId="memory" onToggle={() => {}} renderBody={() => <span>body</span>} />,
    )
    const row = getByTestId('setup-row-memory')
    const dots = Array.from(row.querySelectorAll('*')).filter(
      (n) => getComputedStyle(n as HTMLElement).backgroundColor === 'rgb(28, 162, 77)',
    )
    expect(dots).toHaveLength(1)
    expect(dots[0].parentElement!.textContent).toBe('Ready')
    expect(getComputedStyle(getByText('Memory')).fontSize).toBe('14px')
    expect(getComputedStyle(getByText('body').parentElement!).paddingLeft).toBe('16px')
  })
})

