import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import type {
  SpeechModelBridge,
  SpeechModelRequest,
  SpeechModelState,
} from '../../lib/macSpeechModel'
import { OFFLINE_MODEL_CARD_DISMISSED, OfflineModelCard } from './OfflineModelCard'

// docs/PLAN-offline-speech-model.md R12, against a stand-in for the Mac app's bridge.

const TOTAL = 529_766_194

class FakeModelMac implements SpeechModelBridge {
  requests: SpeechModelRequest['type'][] = []
  constructor(
    public state: SpeechModelState = {
      state: 'absent',
      name: 'Cohere Transcribe 2 Nano',
      received: 0,
      total: TOTAL,
      error: null,
    },
  ) {}

  async postMessage(message: SpeechModelRequest): Promise<unknown> {
    this.requests.push(message.type)
    if (message.type === 'download')
      this.state = { ...this.state, state: 'installed', received: TOTAL }
    return { ...this.state }
  }
}

const settle = () => new Promise((r) => setTimeout(r, 10))

describe('Today: offer the offline speech model (R12)', () => {
  beforeEach(() => localStorage.clear())

  it('is not there in a browser', async () => {
    const { container } = render(<OfflineModelCard bridge={null} />)
    await settle()
    expect(container).toBeEmptyDOMElement()
  })

  it('is not there once the model is on the Mac, or on an Intel Mac', async () => {
    for (const state of ['installed', 'unsupported'] as const) {
      const mac = new FakeModelMac()
      mac.state = { ...mac.state, state }
      const { container, unmount } = render(<OfflineModelCard bridge={mac} />)
      await settle()
      expect(container).toBeEmptyDOMElement()
      unmount()
    }
  })

  it('downloads from Today and then says it is ready', async () => {
    const user = userEvent.setup()
    const mac = new FakeModelMac()
    render(<OfflineModelCard bridge={mac} />)
    const card = await screen.findByTestId('today-offline-model')
    expect(card).toHaveTextContent('Cohere Transcribe 2 Nano')
    await user.click(within(card).getByRole('button', { name: 'Download (530 MB)' }))
    expect(mac.requests).toContain('download')
    await waitFor(() => expect(screen.getByTestId('today-offline-model-ready')).toBeVisible())
  })

  it('stays closed once the member closes it', async () => {
    const user = userEvent.setup()
    const mac = new FakeModelMac()
    const { unmount } = render(<OfflineModelCard bridge={mac} />)
    await user.click(await screen.findByTestId('today-offline-model-dismiss'))
    expect(screen.queryByTestId('today-offline-model')).toBeNull()
    expect(localStorage.getItem(OFFLINE_MODEL_CARD_DISMISSED)).toBe('1')
    unmount()
    const { container } = render(<OfflineModelCard bridge={new FakeModelMac()} />)
    await settle()
    expect(container).toBeEmptyDOMElement()
  })
})
