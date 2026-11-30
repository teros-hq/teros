import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveRetention } from '@teros/shared'
import '../../i18n' // initialize i18next (en-US via mocked expo-localization)
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { RetentionConfirmModal } from './RetentionConfirmModal'
import { useAuthStore } from '../../store/authStore'

const signIn = (edition: 'cloud' | 'self-hosted') =>
  useAuthStore.setState({ user: { userId: 'u1', email: 'a@example.com', edition } } as any)

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

describe('RetentionConfirmModal', () => {
  it('shows the title, provider notice and both actions when open', async () => {
    renderWithTamagui(
      <RetentionConfirmModal
        open
        info={resolveRetention('anthropic-oauth')}
        modelName="Claude Pro/Max"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(await screen.findByText('Heads up about your data')).toBeTruthy()
    expect(screen.getByText(/Claude Pro\/Max trains on your conversations/i)).toBeTruthy()
    expect(screen.getByTestId('retention-confirm-accept')).toBeTruthy()
    expect(screen.getByTestId('retention-confirm-cancel')).toBeTruthy()
  })

  it('fires onConfirm and onCancel from the buttons', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    renderWithTamagui(
      <RetentionConfirmModal
        open
        info={resolveRetention('minimax')}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )
    fireEvent.click(await screen.findByTestId('retention-confirm-accept'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('retention-confirm-cancel'))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('shows the verification date for a classified provider', async () => {
    renderWithTamagui(
      <RetentionConfirmModal open info={resolveRetention('minimax')} onConfirm={() => {}} onCancel={() => {}} />,
    )
    expect(await screen.findByTestId('retention-confirm-verified')).toBeTruthy()
  })

  it('claims no verification for a provider Teros has not classified', async () => {
    signIn('self-hosted')
    renderWithTamagui(
      <RetentionConfirmModal
        open
        info={resolveRetention('openai-compatible')}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(await screen.findByText(/haven't classified this provider/i)).toBeTruthy()
    expect(screen.queryByTestId('retention-confirm-verified')).toBeNull()
    expect(screen.queryByText(/Policy verified on/)).toBeNull()
  })

  it('on the cloud keeps the verification date for an unclassified provider, as on dev', async () => {
    signIn('cloud')
    renderWithTamagui(
      <RetentionConfirmModal
        open
        info={resolveRetention('openai-compatible')}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(await screen.findByTestId('retention-confirm-verified')).toBeTruthy()
  })

  it('renders nothing when closed', () => {
    renderWithTamagui(
      <RetentionConfirmModal open={false} info={null} onConfirm={() => {}} onCancel={() => {}} />,
    )
    expect(screen.queryByTestId('retention-confirm-modal')).toBeNull()
  })
})
