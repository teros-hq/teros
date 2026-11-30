import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { ProviderCard } from './ProvidersWindowContent'
import { useAuthStore } from '../../store/authStore'

const signIn = (edition: 'cloud' | 'self-hosted') =>
  useAuthStore.setState({ user: { userId: 'u1', email: 'a@example.com', role: 'admin', edition } } as any)

beforeEach(() => signIn('self-hosted'))

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

const model = (name: string, extra: Record<string, unknown> = {}) => ({
  modelId: `openai-compatible-${name.replace(/[^a-zA-Z0-9]/g, '-')}`,
  modelString: name,
  capabilities: { streaming: true, tools: true, vision: false },
  context: { maxTokens: 128000, maxOutputTokens: 32768 },
  kind: 'chat',
  ...extra,
})

const provider = {
  providerId: 'prov_nan',
  providerType: 'openai-compatible',
  displayName: 'NaN',
  config: { baseUrl: 'https://api.example.test/v1' },
  models: [
    ...['glm5.3', 'kimi-k3.1-pro', 'deepseek-v4-flash', 'hy4', 'hy4-flash', 'qwen4-max', 'qwen3.8-max', 'glm5.3-flash'].map((n) => model(n)),
    model('gemma4', { kind: undefined }),
    model('old-model', { gone: true }),
  ],
  otherModels: [
    { modelId: 'k', modelString: 'kokoro', kind: 'speech' },
    { modelId: 'e', modelString: 'qwen3-embedding', kind: 'embedding' },
  ],
  defaultModelId: 'openai-compatible-glm5-3',
  isDefault: true,
  priority: 0,
  status: 'active' as const,
  createdAt: new Date(0).toISOString(),
}

function renderCard(onTest = vi.fn(), onSaveModelSetting = vi.fn(async (_setting: unknown) => {})) {
  const view = renderWithTamagui(
    <ProviderCard
      provider={provider as any}
      onTest={onTest}
      onDelete={() => {}}
      onSetDefault={() => {}}
      onSetDefaultModel={() => {}}
      onSaveModelSetting={onSaveModelSetting}
      testing={false}
      settingDefault={false}
    />,
  )
  fireEvent.click(view.getByTestId('provider-card-header'))
  return { ...view, onTest, onSaveModelSetting }
}

describe('ProviderCard — models discovered from an openai-compatible endpoint', () => {
  it('lists chat models by name, searchable, and says which ones are gone or undeclared', () => {
    const { getByTestId, queryByTestId, getByText } = renderCard()
    expect(getByTestId('provider-model-kimi-k3.1-pro')).toBeTruthy()
    expect(getByText('no longer offered by the endpoint')).toBeTruthy()
    expect(getByText('kind not declared by the endpoint')).toBeTruthy()
    fireEvent.change(getByTestId('provider-model-search'), { target: { value: 'kimi' } })
    expect(getByTestId('provider-model-kimi-k3.1-pro')).toBeTruthy()
    expect(queryByTestId('provider-model-glm5.3')).toBeNull()
  })

  it('names the models that are not for chat instead of offering them', () => {
    const { getByText, queryByTestId } = renderCard()
    expect(getByText(/2 more models are not chat models \(speech, embedding\)/)).toBeTruthy()
    expect(queryByTestId('provider-model-kokoro')).toBeNull()
  })

  it('refreshes the list from the endpoint on demand', () => {
    const { getByTestId, onTest } = renderCard()
    const before = onTest.mock.calls.length
    fireEvent.click(getByTestId('provider-refresh-models'))
    expect(onTest.mock.calls.length).toBe(before + 1)
  })
})

describe('ProviderCard — settings for one discovered model', () => {
  it('saves a temperature for that model and leaves the rest to the endpoint', async () => {
    const { getByTestId, getByText, onSaveModelSetting } = renderCard()
    fireEvent.click(getByTestId('provider-model-settings-kimi-k3.1-pro'))
    expect(getByText('Settings for kimi-k3.1-pro')).toBeTruthy()
    expect(getByText(/assumed by Teros because the endpoint does not say/)).toBeTruthy()
    fireEvent.change(getByTestId('provider-model-temperature'), { target: { value: '0.4' } })
    fireEvent.click(getByTestId('provider-model-save'))
    await waitFor(() => expect(onSaveModelSetting).toHaveBeenCalledTimes(1))
    expect(onSaveModelSetting.mock.calls[0][0]).toEqual({
      model: 'kimi-k3.1-pro',
      temperature: 0.4,
      contextWindow: null,
      maxOutputTokens: null,
    })
  })
})

describe('ProviderCard — the same provider on the cloud', () => {
  it('shows the model list as dev did: ids as titles, no kind notes, search, refresh, settings or non-chat note', () => {
    signIn('cloud')
    const { getByTestId, queryByTestId, queryByText, getAllByText } = renderCard()
    expect(getAllByText('openai-compatible-kimi-k3-1-pro').length).toBeGreaterThan(0)
    expect(queryByText('kind not declared by the endpoint')).toBeNull()
    expect(queryByTestId('provider-model-search')).toBeNull()
    expect(queryByTestId('provider-refresh-models')).toBeNull()
    expect(queryByTestId('provider-model-settings-kimi-k3.1-pro')).toBeNull()
    expect(queryByText(/more models are not chat models/)).toBeNull()
    expect(getByTestId('provider-model-kimi-k3.1-pro')).toBeTruthy()
  })
})
