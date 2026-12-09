import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  formatBytes,
  parseSpeechModel,
  type SpeechModelBridge,
  type SpeechModelRequest,
  type SpeechModelState,
} from '../../lib/macSpeechModel'
import { OfflineSpeechModel } from './OfflineSpeechModel'

// docs/PLAN-offline-speech-model.md R6, R7, against a stand-in for the Mac app's bridge.

const TOTAL = 529_766_194

class FakeModelMac implements SpeechModelBridge {
  requests: SpeechModelRequest['type'][] = []
  state: SpeechModelState = {
    state: 'absent',
    name: 'Cohere Transcribe 2 Nano',
    received: 0,
    total: TOTAL,
    error: null,
  }
  /** What a download does: start, then finish or fail on the next ask. */
  onDownload: 'start' | 'fail' = 'start'

  async postMessage(message: SpeechModelRequest): Promise<unknown> {
    this.requests.push(message.type)
    if (message.type === 'download') {
      this.state =
        this.onDownload === 'fail'
          ? { ...this.state, state: 'failed', error: 'Not enough free space on this Mac' }
          : { ...this.state, state: 'downloading', received: TOTAL / 4, error: null }
    }
    if (message.type === 'cancel' || message.type === 'remove')
      this.state = { ...this.state, state: 'absent', received: 0 }
    return { ...this.state }
  }
}

describe('Dictate → Models: offline speech on this Mac', () => {
  it('is not there in a browser, or in a Mac app that does not answer (R7)', async () => {
    const { container } = render(<OfflineSpeechModel bridge={null} />)
    expect(container).toBeEmptyDOMElement()
    const older: SpeechModelBridge = { postMessage: () => undefined }
    const { container: other } = render(<OfflineSpeechModel bridge={older} />)
    await new Promise((r) => setTimeout(r, 10))
    expect(other).toBeEmptyDOMElement()
  })

  it('downloads with progress, then shows it ready and removes it (R7)', async () => {
    const user = userEvent.setup()
    const mac = new FakeModelMac()
    render(<OfflineSpeechModel bridge={mac} />)
    const section = await screen.findByTestId('offline-speech-model')
    expect(section).toHaveTextContent('Cohere Transcribe 2 Nano')
    await user.click(within(section).getByRole('button', { name: 'Download (530 MB)' }))
    expect(await within(section).findByTestId('offline-model-progress')).toBeInTheDocument()
    expect(section).toHaveTextContent('25% of 530 MB')

    // The Mac finishes; the page hears it on its next ask.
    mac.state = { ...mac.state, state: 'installed', received: TOTAL }
    expect(
      await within(section).findByTestId('offline-model-ready', {}, { timeout: 3000 }),
    ).toHaveTextContent('Offline dictations use it')
    await user.click(within(section).getByRole('button', { name: 'Remove' }))
    expect(
      await within(section).findByRole('button', { name: 'Download (530 MB)' }),
    ).toBeInTheDocument()
    expect(mac.requests).toEqual(expect.arrayContaining(['get', 'download', 'remove']))
  })

  it('cancels a download (R7)', async () => {
    const user = userEvent.setup()
    const mac = new FakeModelMac()
    render(<OfflineSpeechModel bridge={mac} />)
    const section = await screen.findByTestId('offline-speech-model')
    await user.click(within(section).getByRole('button', { name: /Download/ }))
    await user.click(await within(section).findByRole('button', { name: 'Cancel' }))
    expect(await within(section).findByRole('button', { name: /Download/ })).toBeInTheDocument()
    expect(mac.requests).toContain('cancel')
  })

  it('says why a download failed and offers Try again (R7)', async () => {
    const user = userEvent.setup()
    const mac = new FakeModelMac()
    mac.onDownload = 'fail'
    render(<OfflineSpeechModel bridge={mac} />)
    const section = await screen.findByTestId('offline-speech-model')
    await user.click(within(section).getByRole('button', { name: /Download/ }))
    expect(await within(section).findByRole('alert')).toHaveTextContent('Not enough free space')
    mac.onDownload = 'start'
    await user.click(within(section).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(section).getByTestId('offline-model-progress')).toBeTruthy())
  })

  it('tells an Intel Mac it keeps Apple’s speech (R7)', async () => {
    const mac = new FakeModelMac()
    mac.state = { ...mac.state, state: 'unsupported' }
    render(<OfflineSpeechModel bridge={mac} />)
    const section = await screen.findByTestId('offline-speech-model')
    expect(section).toHaveTextContent('needs a Mac with Apple silicon')
    expect(within(section).queryByRole('button')).toBeNull()
  })
})

describe('parseSpeechModel (R6)', () => {
  it('reads every well-formed answer, received never past total', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('absent', 'downloading', 'installed', 'failed', 'unsupported'),
        fc.string({ minLength: 1 }),
        fc.nat(),
        fc.nat(),
        fc.option(fc.string(), { nil: null }),
        (state, name, received, total, error) => {
          const parsed = parseSpeechModel({ state, name, received, total, error })
          expect(parsed?.state).toBe(state)
          expect(parsed?.received).toBeLessThanOrEqual(total)
        },
      ),
    )
  })

  it('refuses anything malformed', () => {
    const good = { state: 'absent', name: 'M', received: 0, total: 1 }
    expect(parseSpeechModel(good)).not.toBeNull()
    for (const bad of [
      null,
      'absent',
      { ...good, state: 'gone' },
      { ...good, name: '' },
      { ...good, received: -1 },
      { ...good, total: Number.NaN },
      { ...good, error: 3 },
    ])
      expect(parseSpeechModel(bad)).toBeNull()
  })

  it('formats sizes', () => {
    expect(formatBytes(TOTAL)).toBe('530 MB')
    expect(formatBytes(1_300_000_000)).toBe('1.3 GB')
  })
})
