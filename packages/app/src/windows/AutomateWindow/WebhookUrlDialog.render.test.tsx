import { fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { WebhookUrlDialog } from './WebhookUrlDialog'

describe('WebhookUrlDialog copy', () => {
  it('copies the URL and says Copied', async () => {
    await i18n.changeLanguage('en-US')
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const view = renderWithTamagui(<WebhookUrlDialog url="https://example.net/hook/abc" onClose={() => {}} />)
    fireEvent.click(view.getByTestId('webhook-url-copy'))
    await waitFor(() => expect(view.getByText('Copied')).toBeTruthy())
    expect(writeText).toHaveBeenCalledWith('https://example.net/hook/abc')
  })

  it('without a clipboard it says to copy the URL by hand', async () => {
    await i18n.changeLanguage('en-US')
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const view = renderWithTamagui(<WebhookUrlDialog url="https://example.net/hook/abc" onClose={() => {}} />)
    fireEvent.click(view.getByTestId('webhook-url-copy'))
    await waitFor(() => expect(view.getByText(/Clipboard unavailable/)).toBeTruthy())
  })
})
