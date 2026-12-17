import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithTamagui } from '../../../test/renderWithTamagui'
import { ToolCallBlock } from './ToolCallBlock'
import type { ToolCall } from './types'

/**
 * TER-461 — ToolCallBlock is the dispatcher: it resolves the renderer by (mcaId, toolName)
 * through McaRegistry and forwards the COMPLETE tool contract to it, deriving `appIcon` from
 * the mcaId. We pin that contract because it has drifted before (one build stopped passing
 * attachments/appIcon/irreversible → the irreversibility badge disappeared, Renderer
 * UX v2 §8).
 *
 * We mock the `../../mca` barrel (which eagerly registers every MCA renderer — a
 * huge Flow-typed graph) to load only the dispatcher's mapping logic and
 * stay in platform scope: resolving the concrete renderer is the job of
 * McaRegistry (covered in #224). The mock returns a spy renderer that captures props.
 *
 * `formatToolCallText` (same file) is NOT tested: no live consumer in the repo
 * (only the barrel + compiled bundles) → dead code, tracked in TER-478.
 */
const h = vi.hoisted(() => {
  const captured: { props?: Record<string, unknown> } = {}
  const Spy = (props: Record<string, unknown>) => {
    captured.props = props
    return null
  }
  return { captured, getRenderer: vi.fn(() => Spy) }
})
vi.mock('../../mca', () => ({
  McaRegistry: { getToolCallRendererByMcpId: h.getRenderer },
}))
const app = vi.hoisted(() => ({ props: undefined as Record<string, unknown> | undefined }))
vi.mock('../../agent-app-ui/AgentAppToolCallRenderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agent-app-ui/AgentAppToolCallRenderer')>()),
  AgentAppToolCallRenderer: (props: Record<string, unknown>) => {
    app.props = props
    return null
  },
}))

describe('ToolCallBlock — dispatcher', () => {
  const origBackend = process.env.EXPO_PUBLIC_BACKEND_URL
  beforeEach(() => {
    h.captured.props = undefined
    app.props = undefined
    h.getRenderer.mockClear()
  })
  afterEach(() => {
    process.env.EXPO_PUBLIC_BACKEND_URL = origBackend
  })

  it('resuelve el renderer por (mcaId, toolName) y le reenvía el contrato completo con appIcon derivado', () => {
    process.env.EXPO_PUBLIC_BACKEND_URL = 'http://be.test'
    const tool: ToolCall = {
      toolCallId: 'tc_1',
      toolName: 'run',
      mcaId: 'mca.x',
      input: { command: 'ls' },
      status: 'completed',
      output: 'ok',
      duration: 42,
      attachments: [{ url: 'http://a/1', mime: 'image/png' }],
      permissionRequestId: 'pr_1',
      irreversible: true,
    }
    renderWithTamagui(<ToolCallBlock tool={tool} />)

    expect(h.getRenderer).toHaveBeenCalledWith('mca.x', 'run')
    expect(h.captured.props).toEqual({
      toolCallId: 'tc_1',
      toolName: 'run',
      input: { command: 'ls' },
      status: 'completed',
      output: 'ok',
      error: undefined,
      duration: 42,
      attachments: [{ url: 'http://a/1', mime: 'image/png' }],
      appId: undefined,
      structuredContent: undefined,
      // Forwarded as well as being used to derive appIcon: `mcaId` keys layer 1
      // of the approval intent ladder (the per-MCA permission descriptions).
      // Omitting it left that layer permanently dead in production.
      mcaId: 'mca.x',
      appIcon: 'http://be.test/static/mcas/mca.x/icon.svg',
      permissionRequestId: 'pr_1',
      irreversible: true,
    })
  })

  it('deriva appIcon undefined cuando el tool no trae mcaId', () => {
    const tool: ToolCall = { toolCallId: 'tc_2', toolName: 't', status: 'running' }
    renderWithTamagui(<ToolCallBlock tool={tool} />)

    expect(h.getRenderer).toHaveBeenCalledWith(undefined, 't')
    expect(h.captured.props?.appIcon).toBeUndefined()
  })

  it('las meta-tools de descubrimiento del proxy no renderizan nada', () => {
    for (const toolName of ['list-installed-apps', 'list-app-tools']) {
      const tool: ToolCall = { toolCallId: `tc_${toolName}`, toolName, status: 'completed' }
      renderWithTamagui(<ToolCallBlock tool={tool} />)
    }

    expect(h.getRenderer).not.toHaveBeenCalled()
    expect(h.captured.props).toBeUndefined()
  })

  it('execute-tool sin tunelar (resolución fallida) también se oculta — es ruido interno del agente', () => {
    // Resolvable calls arrive tunnelled to the target tool name
    // backend-side, so every execute-tool block that reaches the UI is an
    // unresolvable call (model typo). The agent self-corrects from the
    // error; the user should only see the final, correct call.
    const tool: ToolCall = { toolCallId: 'tc_e', toolName: 'execute-tool', status: 'failed', error: 'boom' }
    renderWithTamagui(<ToolCallBlock tool={tool} />)

    expect(h.getRenderer).not.toHaveBeenCalled()
    expect(h.captured.props).toBeUndefined()
  })

  it('[AAUI-AC-7] a completed app call with a structured result goes to the app renderer, the registry card as fallback', () => {
    const tool: ToolCall = {
      toolCallId: 'tc_2',
      toolName: 'company-os_get-strategic-view',
      mcaId: 'app.company-os',
      appId: 'app_1',
      status: 'completed',
      output: '# Strategy',
      structuredContent: { company: { name: 'Flowing' } },
    }
    renderWithTamagui(<ToolCallBlock tool={tool} />)
    expect(app.props?.appId).toBe('app_1')
    expect(app.props?.structuredContent).toEqual({ company: { name: 'Flowing' } })
    expect(typeof app.props?.fallback).toBe('function')
    expect(h.captured.props).toBeUndefined()
  })

  it('[AAUI-AC-9] an app call without a result still goes to the app card, which gives it the app icon', () => {
    const tool: ToolCall = {
      toolCallId: 'tc_3',
      toolName: 'company-os_get-strategic-view',
      mcaId: 'app.company-os',
      appId: 'app_1',
      status: 'running',
    }
    renderWithTamagui(<ToolCallBlock tool={tool} />)
    expect(app.props?.appId).toBe('app_1')
    expect(app.props?.status).toBe('running')
  })

  it('[AAUI-AC-7] a call of no Agent App keeps the registry card', () => {
    const tool: ToolCall = {
      toolCallId: 'tc_4',
      toolName: 'gmail_send',
      mcaId: 'mca.gmail',
      status: 'completed',
      output: 'ok',
    }
    renderWithTamagui(<ToolCallBlock tool={tool} />)
    expect(app.props).toBeUndefined()
    expect(h.captured.props?.toolName).toBe('gmail_send')
  })
})
