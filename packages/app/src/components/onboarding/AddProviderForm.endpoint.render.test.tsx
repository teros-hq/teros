import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { AddProviderForm } from './AddProviderForm'
import { useAuthStore } from '../../store/authStore'

const signIn = (edition: 'cloud' | 'self-hosted') =>
  useAuthStore.setState({ user: { userId: 'u1', email: 'a@example.com', edition } } as any)

beforeEach(() => signIn('self-hosted'))

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

function renderCustom(onAdd = vi.fn()) {
  const view = renderWithTamagui(
    <AddProviderForm
      onAdd={onAdd}
      onStartOAuth={() => {}}
      onCompleteOAuth={() => {}}
      onCancel={() => {}}
      adding={false}
      completing={false}
      oauthState={null}
    />,
  )
  fireEvent.click(view.getByText('Custom (OpenAI-compatible)'))
  return { ...view, onAdd }
}

function type(input: Element, value: string) {
  fireEvent.change(input, { target: { value } })
}

describe('AddProviderForm — a Custom provider asks only for address and key', () => {
  it('shows no model field until the advanced option is opened', () => {
    const { queryByTestId, getByTestId, getByText } = renderCustom()
    expect(queryByTestId('endpoint-exact-model')).toBeNull()
    expect(getByText(/uses the first chat model that answers/)).toBeTruthy()
    fireEvent.click(getByTestId('endpoint-exact-model-toggle'))
    expect(getByTestId('endpoint-exact-model')).toBeTruthy()
  })

  it('sends no model when nothing was typed', () => {
    const { container, getAllByText, onAdd } = renderCustom()
    const inputs = container.querySelectorAll('input')
    type(inputs[0], 'NaN')
    type(inputs[1], 'https://api.example.test/v1')
    const buttons = getAllByText('Add Provider')
    fireEvent.click(buttons[buttons.length - 1])
    expect(onAdd).toHaveBeenCalledTimes(1)
    const config = onAdd.mock.calls[0][3]
    expect(config).toEqual({ baseUrl: 'https://api.example.test/v1' })
  })

  it('sends the hand-typed model as the only model when the advanced field is used', () => {
    const { container, getByTestId, getAllByText, onAdd } = renderCustom()
    const inputs = container.querySelectorAll('input')
    type(inputs[0], 'NaN')
    type(inputs[1], 'https://api.example.test/v1')
    fireEvent.click(getByTestId('endpoint-exact-model-toggle'))
    type(getByTestId('endpoint-exact-model'), 'kimi-k3.1-pro')
    const buttons = getAllByText('Add Provider')
    fireEvent.click(buttons[buttons.length - 1])
    expect(onAdd.mock.calls[0][3]).toEqual({ baseUrl: 'https://api.example.test/v1', model: 'kimi-k3.1-pro' })
  })
})

describe('AddProviderForm — a Custom provider on the cloud', () => {
  it('shows the optional model field open, under the address, and sends what was typed, as on dev', () => {
    signIn('cloud')
    const { container, queryByTestId, getByPlaceholderText, getAllByText, onAdd } = renderCustom()
    expect(queryByTestId('endpoint-exact-model-toggle')).toBeNull()
    const model = getByPlaceholderText('auto-discover from /v1/models')
    const inputs = Array.from(container.querySelectorAll('input'))
    expect(inputs.indexOf(model as HTMLInputElement)).toBe(2)
    type(inputs[0], 'NaN')
    type(inputs[1], 'https://api.example.test/v1')
    type(model, 'kimi-k3.1-pro')
    const buttons = getAllByText('Add Provider')
    fireEvent.click(buttons[buttons.length - 1])
    expect(onAdd.mock.calls[0][3]).toEqual({ baseUrl: 'https://api.example.test/v1', model: 'kimi-k3.1-pro' })
  })

  it('lists the provider descriptions dev showed', () => {
    signIn('cloud')
    const { getByText } = renderWithTamagui(
      <AddProviderForm
        onAdd={vi.fn()}
        onStartOAuth={() => {}}
        onCompleteOAuth={() => {}}
        onCancel={() => {}}
        adding={false}
        completing={false}
        oauthState={null}
      />,
    )
    expect(getByText('Your own Cloudflare account — Kimi K2.5 & K2.6 (user secret)')).toBeTruthy()
    expect(getByText('Private inference in the EU — GLM 5.3, DeepSeek V4 Flash, Qwen3.6, Gemma 4 (BYOK)')).toBeTruthy()
  })
})
