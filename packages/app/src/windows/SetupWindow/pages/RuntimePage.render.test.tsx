import { describe, expect, it } from 'vitest'
import i18n from '../../../i18n'
import { useSetupStore } from '../../../store/setupStore'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import RuntimePage from './RuntimePage'

const withRuntime = (state: string, extra: Record<string, unknown> = {}) =>
  useSetupStore.setState({
    status: {
      edition: 'self-hosted',
      isAdmin: true,
      summary: { ready: 0, total: 1, pendingRecommended: 0 },
      requirements: [{ id: 'apps.runtime', kind: 'feature', title: 'x', level: 'recommended', who: 'operator', state, source: 'built-in', ...extra }],
    },
  } as any)

describe('RuntimePage', () => {
  it('says it works on its own when fine', async () => {
    await i18n.changeLanguage('es-ES')
    withRuntime('ready')
    const v = renderWithTamagui(<RuntimePage onBack={() => {}} onNavigate={() => {}} />)
    expect(v.getByTestId('setup-runtime-fine').textContent).toBe('Funciona solo. No tienes que hacer nada.')
    expect(v.queryByTestId('setup-run-apps.runtime')).toBeNull()
  })

  it('shows the reason and the server command when broken', async () => {
    await i18n.changeLanguage('es-ES')
    withRuntime('broken', {
      reason: { code: 'runtime_unreachable', params: { detail: 'no answer' } },
      fix: { kind: 'run', where: 'docker compose up -d' },
    })
    const v = renderWithTamagui(<RuntimePage onBack={() => {}} onNavigate={() => {}} />)
    expect(v.getByTestId('setup-runtime-reason').textContent).toContain('no answer')
    expect((v.getByTestId('setup-command-apps.runtime') as HTMLInputElement).value).toBe('docker compose up -d')
  })
})
