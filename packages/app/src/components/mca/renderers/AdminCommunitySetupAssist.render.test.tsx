import { fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TamaguiProvider } from 'tamagui'
import type { ReactElement } from 'react'

vi.mock('../../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({
    agent: { listAgents: async () => ({ agents: [{ agentId: 'ag_iria', name: 'Iria' }] }) },
  }),
}))
vi.mock('../../../hooks/mca/useToolDetails', () => ({
  useToolDetails: () => ({ data: null, loading: false }),
  toolDetailsCache: { reset: () => {} },
}))

import config from '../../../../tamagui.config'
import i18n from '../../../i18n'
import { PermissionContext, type ToolCallRendererProps } from '../types'
import { AdminCommunityToolCallRenderer } from './AdminCommunityRenderer'

const callbacks = { onGrant: vi.fn(), onGrantAlways: vi.fn(), onDeny: vi.fn(), onDenyAlways: vi.fn() }

function show(props: Partial<ToolCallRendererProps>): ReturnType<typeof render> {
  const ui: ReactElement = (
    <TamaguiProvider config={config} defaultTheme="light">
      <PermissionContext.Provider value={callbacks}>
        <AdminCommunityToolCallRenderer toolCallId="tc1" toolName="teros-admin_enable-memory" status="completed" {...props} />
      </PermissionContext.Provider>
    </TamaguiProvider>
  )
  return render(ui)
}

beforeEach(async () => {
  await i18n.changeLanguage('es-ES')
  for (const fn of Object.values(callbacks)) fn.mockReset()
})

describe('Iria setup tools in the chat', () => {
  it('asks before turning memory on: the plan with numbered steps and Sí, hazlo / No', () => {
    const view = show({
      status: 'pending_permission',
      permissionRequestId: 'pr1',
      appId: 'app1',
      input: { where: 'local', download: true },
    })
    expect(view.getByText('Iria quiere hacer esto')).toBeTruthy()
    expect(view.getByText('Activar la memoria en este ordenador')).toBeTruthy()
    expect(view.getByText('Descargar el modelo nomic-embed-text en Ollama')).toBeTruthy()
    expect(view.getByText('Hacer una prueba rápida')).toBeTruthy()
    expect(view.getByText('Activar la memoria para todos los agentes')).toBeTruthy()
    expect(view.queryByText(i18n.t('mca.permission.allowAlways'))).toBeNull()
    fireEvent.click(view.getByText('Sí, hazlo'))
    expect(callbacks.onGrant).toHaveBeenCalledWith('pr1')
    fireEvent.click(view.getByText('No'))
    expect(callbacks.onDeny).toHaveBeenCalledWith('pr1')
  })

  it('reads the v4 permission marker as a pending plan too, and skips the download when the model is there', () => {
    const view = show({
      toolName: 'teros-admin_enable-memory',
      output: JSON.stringify({ status: 'permission_requested', permissionRequestId: 'pr2', appId: 'app1' }),
      input: { where: 'local', download: false },
    })
    expect(view.queryByText('Descargar el modelo nomic-embed-text en Ollama')).toBeNull()
    expect(view.getByText('Hacer una prueba rápida')).toBeTruthy()
    fireEvent.click(view.getByText('Sí, hazlo'))
    expect(callbacks.onGrant).toHaveBeenCalledWith('pr2')
  })

  it('shows what was done as lines with check marks', () => {
    const view = show({
      output: JSON.stringify({
        area: 'memory',
        done: true,
        ok: true,
        steps: [
          { id: 'memory.pull', state: 'done', detail: 'nomic-embed-text' },
          { id: 'memory.test', state: 'done' },
          { id: 'memory.active', state: 'done' },
        ],
      }),
    })
    expect(view.getByText('Modelo descargado')).toBeTruthy()
    expect(view.getByText('ollama pull nomic-embed-text')).toBeTruthy()
    expect(view.getByText('Prueba superada')).toBeTruthy()
    expect(view.getByText('Memoria activada')).toBeTruthy()
  })

  it('a read-only check is a line per finding, with the honest outcome', () => {
    const view = show({
      toolName: 'teros-admin_check-setup',
      input: { area: 'memory' },
      output: JSON.stringify({
        area: 'memory',
        done: true,
        ok: false,
        steps: [
          { id: 'ollama.found', state: 'done' },
          { id: 'ollama.reachable', state: 'failed', detail: 'host.docker.internal:11434' },
        ],
      }),
    })
    expect(view.getByText('Busco Ollama en este ordenador')).toBeTruthy()
    expect(view.getByText('encontrado')).toBeTruthy()
    expect(view.getByText('host.docker.internal:11434 · sin respuesta')).toBeTruthy()
  })

  it('the overview lists the areas that are off, each with Configurar', () => {
    const view = show({
      toolName: 'teros-admin_check-setup',
      input: { area: 'overview' },
      output: JSON.stringify({
        area: 'overview',
        done: true,
        ok: true,
        steps: [
          { id: 'overview.memory', state: 'pending', detail: 'off' },
          { id: 'overview.voice', state: 'done', detail: 'active' },
          { id: 'overview.mail', state: 'pending', detail: 'off' },
        ],
      }),
    })
    expect(view.getByText('He revisado la configuración de Teros')).toBeTruthy()
    expect(view.getByTestId('setup-assist-area-memory')).toBeTruthy()
    expect(view.queryByTestId('setup-assist-area-voice')).toBeNull()
    expect(view.getAllByText('Configurar')).toHaveLength(2)
  })

  it('the email test says it was sent to your address', () => {
    const view = show({
      toolName: 'teros-admin_test-setup-row',
      input: { id: 'email' },
      output: JSON.stringify({ ok: true, message: 'sent' }),
    })
    expect(view.getByText('Correo de prueba enviado a tu dirección')).toBeTruthy()
  })
})
