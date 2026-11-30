import { emptyLocalServiceStatus, type LocalServiceView } from '@teros/shared'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const localInstall = vi.fn()
const localStatus = vi.fn()
const localRemove = vi.fn()
const localCancel = vi.fn()
vi.mock('../../services/terosClientSingleton', () => ({
  getTerosClient: () => ({ setup: { localInstall, localStatus, localRemove, localCancel } }),
}))

import i18n from '../../i18n'
import { renderWithTamagui } from '../../test/renderWithTamagui'
import { LocalServicePanel } from './LocalServicePanel'

const OFFER: LocalServiceView['offer'] = {
  id: 'whisper',
  defaultVariant: 'small',
  variants: [
    { id: 'small', downloadBytes: 1_029_000_000, diskBytes: 2_700_000_000, memoryBytes: 700_000_000, secondsPerNote: 3, recommended: true },
    {
      id: 'medium',
      downloadBytes: 2_070_000_000,
      diskBytes: 3_740_000_000,
      memoryBytes: 2_000_000_000,
      secondsPerNote: 7,
      recommended: false,
      problem: { code: 'no_memory', params: { needBytes: '2000000000', freeBytes: '1500000000' } },
    },
  ],
}

function installing(): LocalServiceView {
  const status = emptyLocalServiceStatus('whisper', 'installing')
  status.variant = 'small'
  status.steps[0] = { id: 'image', state: 'running', doneBytes: 212_000_000, totalBytes: 541_000_000 }
  return { offer: OFFER, status, active: false }
}

afterEach(() => {
  localInstall.mockReset()
  localStatus.mockReset()
  localRemove.mockReset()
  localCancel.mockReset()
})

describe('LocalServicePanel (Whisper on this machine)', () => {
  it('says what it does, offers the sizes, disables the one that does not fit with its reason, and starts on one click', async () => {
    await i18n.changeLanguage('en-US')
    localInstall.mockResolvedValue(installing())
    localStatus.mockResolvedValue(installing())
    const view = { offer: OFFER, status: emptyLocalServiceStatus('whisper'), active: false }
    const { getByText, getByTestId } = renderWithTamagui(
      <LocalServicePanel rowId="voice.notes" view={view} onChanged={() => undefined} pollMs={5} />,
    )
    expect(getByText(/Recordings never leave this machine, and no key is needed/)).toBeTruthy()
    expect(getByText(/1.0 GB download · about 700 MB of memory while transcribing · about 3 s per note/)).toBeTruthy()
    expect(getByText(/Not enough memory: this size needs about 2.0 GB and 1.5 GB is free/)).toBeTruthy()
    expect(getByText('Recommended')).toBeTruthy()
    expect(getByTestId('local-whisper-variant-medium').getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(getByTestId('local-whisper-install'))
    await waitFor(() => expect(localInstall).toHaveBeenCalledWith('voice.notes', 'small'))
    await waitFor(() => expect(getByText('Getting the Whisper runtime')).toBeTruthy())
    expect(getByText('212 MB / 541 MB')).toBeTruthy()
    expect(getByText('39%')).toBeTruthy()
    expect(getByText('You can close this window; it keeps going.')).toBeTruthy()
  })

  it('coming back while it installs shows where it is and follows it to Ready', async () => {
    await i18n.changeLanguage('en-US')
    const ready: LocalServiceView = {
      offer: OFFER,
      status: { ...emptyLocalServiceStatus('whisper', 'ready'), variant: 'small', diskBytes: 2_700_000_000 },
      active: true,
    }
    localStatus.mockResolvedValue(ready)
    const onChanged = vi.fn()
    const { getByText } = renderWithTamagui(
      <LocalServicePanel rowId="voice.notes" view={installing()} onChanged={onChanged} pollMs={5} />,
    )
    expect(getByText('Getting the Small model')).toBeTruthy()
    await waitFor(() => expect(getByText('Whisper Small runs on this machine. Ready.')).toBeTruthy())
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(getByText('Remove (frees 2.7 GB)')).toBeTruthy()
  })

  it('a failure says what to do in one line and offers Try again and Remove', async () => {
    await i18n.changeLanguage('en-US')
    const status = emptyLocalServiceStatus('whisper', 'failed')
    status.variant = 'small'
    status.diskBytes = 600_000_000
    status.steps[0] = { id: 'image', state: 'done', totalBytes: 541_000_000 }
    status.steps[1] = { id: 'files', state: 'failed', doneBytes: 10, totalBytes: 486_000_000 }
    status.problem = { code: 'network', step: 'files' }
    const { getByText, getByTestId } = renderWithTamagui(
      <LocalServicePanel rowId="voice.notes" view={{ offer: OFFER, status, active: false }} onChanged={() => undefined} />,
    )
    expect(getByText(/The download stopped: this machine could not reach the internet/)).toBeTruthy()
    expect(getByTestId('local-whisper-retry')).toBeTruthy()
    expect(getByText('Remove (frees 600 MB)')).toBeTruthy()
  })

  it('Remove asks first, then says how much it freed', async () => {
    await i18n.changeLanguage('en-US')
    localRemove.mockResolvedValue({ freedBytes: 2_700_000_000, status: undefined })
    localStatus.mockResolvedValue({ offer: OFFER, status: emptyLocalServiceStatus('whisper'), active: false })
    const view: LocalServiceView = {
      offer: OFFER,
      status: { ...emptyLocalServiceStatus('whisper', 'ready'), variant: 'small', diskBytes: 2_700_000_000 },
      active: true,
    }
    const { getByText, getByTestId } = renderWithTamagui(
      <LocalServicePanel rowId="voice.notes" view={view} onChanged={() => undefined} />,
    )
    fireEvent.click(getByTestId('local-whisper-remove'))
    expect(getByText(/Stop Whisper and delete it\? This frees 2.7 GB, and voice notes go back to Not set./)).toBeTruthy()
    const keep = getByTestId('local-whisper-remove-keep')
    const confirm = getByTestId('local-whisper-remove-confirm')
    expect(keep.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(confirm)
    await waitFor(() => expect(getByText('Whisper removed. 2.7 GB freed. Voice notes are not set now.')).toBeTruthy())
  })

  it('an unsupported processor gets one line and no button that would fail', async () => {
    await i18n.changeLanguage('en-US')
    const view: LocalServiceView = {
      offer: { id: 'whisper', variants: [], problem: { code: 'unsupported_arch', params: { arch: 'riscv64' } } },
      status: emptyLocalServiceStatus('whisper'),
      active: false,
    }
    const { getByText, getByTestId } = renderWithTamagui(
      <LocalServicePanel rowId="voice.notes" view={view} onChanged={() => undefined} />,
    )
    expect(getByText("Whisper cannot run on this machine's processor (riscv64). Use a transcription service instead.")).toBeTruthy()
    expect(getByTestId('local-whisper-install').getAttribute('aria-disabled')).toBe('true')
  })
})
