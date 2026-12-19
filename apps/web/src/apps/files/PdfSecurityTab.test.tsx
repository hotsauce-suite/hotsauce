import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { PdfUnlockPanel, SecurityTab } from './PdfSecurityTab'
import { type SearchableReviewState, SearchableTab } from './PdfToolsTabs'

vi.mock('../../lib/pdf/pdfToolsWasm', () => ({
  inspectPdf: vi.fn().mockResolvedValue({
    version: '1.7',
    encrypted: false,
    hasInfo: true,
    hasXmp: false,
    metadata: {
      title: '',
      author: '',
      subject: '',
      keywords: '',
      creator: '',
      producer: '',
    },
  }),
}))

describe('PdfUnlockPanel', () => {
  it('submits the password, clears and refocuses on wrong-password retry', async () => {
    const user = userEvent.setup()
    const onUnlock = vi.fn()
    const { rerender } = render(
      <PdfUnlockPanel fileName="contract.pdf" error={null} busy={false} onUnlock={onUnlock} />,
    )

    const input = screen.getByTestId('pdf-unlock-input') as HTMLInputElement
    await user.type(input, 'wrongpass')
    await user.click(screen.getByTestId('pdf-unlock-submit'))
    expect(onUnlock).toHaveBeenCalledWith('wrongpass')

    rerender(
      <PdfUnlockPanel
        fileName="contract.pdf"
        error="The password is incorrect. Try again."
        busy={false}
        onUnlock={onUnlock}
      />,
    )
    expect(screen.getByTestId('pdf-unlock-error')).toHaveTextContent('The password is incorrect')
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
  })
})

describe('SecurityTab', () => {
  it('enables Strip all metadata when PDF has non-text /Info entries, validates password mismatch, and saves details', async () => {
    const user = userEvent.setup()
    const onSaveMetadata = vi.fn()
    const onStripMetadata = vi.fn()
    const onProtect = vi.fn()

    render(
      <SecurityTab
        bytes={new Uint8Array([1, 2, 3])}
        wasLocked={false}
        busy={false}
        onSaveUnlocked={vi.fn()}
        onSaveMetadata={onSaveMetadata}
        onStripMetadata={onStripMetadata}
        onProtect={onProtect}
      />,
    )

    await waitFor(() => expect(screen.getByTestId('pdf-info-version')).toHaveTextContent('PDF 1.7'))
    // hasInfo is true even though the 6 editable strings are blank, so Strip must be enabled.
    const stripBtn = screen.getByTestId('pdf-metadata-strip')
    expect(stripBtn).not.toBeDisabled()
    await user.click(stripBtn)
    expect(onStripMetadata).toHaveBeenCalledTimes(1)

    await user.type(screen.getByTestId('pdf-meta-title'), 'Board Pack')
    await user.click(screen.getByTestId('pdf-metadata-save'))
    expect(onSaveMetadata).toHaveBeenCalledWith(expect.objectContaining({ title: 'Board Pack' }))

    await user.type(screen.getByTestId('pdf-protect-password'), 'secret-1')
    await user.type(screen.getByTestId('pdf-protect-confirm'), 'secret-2')
    await user.click(screen.getByTestId('pdf-protect-save'))
    expect(screen.getByTestId('pdf-protect-error')).toHaveTextContent('don’t match')
    expect(onProtect).not.toHaveBeenCalled()

    await user.clear(screen.getByTestId('pdf-protect-confirm'))
    await user.type(screen.getByTestId('pdf-protect-confirm'), 'secret-1')
    await user.click(screen.getByTestId('pdf-protect-save'))
    expect(onProtect).toHaveBeenCalledWith('secret-1')
  })
})

function ControlledSearchable({
  initial,
  onSaveReviewed,
}: {
  initial: SearchableReviewState
  onSaveReviewed: (pages: SearchableReviewState['pages']) => void
}) {
  const [review, setReview] = useState<SearchableReviewState | null>(initial)
  return (
    <SearchableTab
      busy={null}
      review={review}
      onChangeReview={setReview}
      onRun={vi.fn()}
      onRunReview={vi.fn()}
      onSaveReviewed={onSaveReviewed}
      onDiscardReview={() => setReview(null)}
    />
  )
}

describe('SearchableTab OCR Verify review', () => {
  it('highlights uncertain lines, clears highlight once edited, and saves edited text', async () => {
    const user = userEvent.setup()
    const onSaveReviewed = vi.fn()
    render(
      <ControlledSearchable
        initial={{
          skipped: 0,
          pages: [
            {
              pageIndex: 0,
              lines: [
                { text: 'Invoice #1042', x: 0.1, y: 0.1, width: 0.5, height: 0.04, confidence: 96 },
                {
                  text: 'M0rgan Holland',
                  x: 0.1,
                  y: 0.2,
                  width: 0.5,
                  height: 0.04,
                  confidence: 64,
                },
              ],
            },
          ],
        }}
        onSaveReviewed={onSaveReviewed}
      />,
    )

    expect(screen.getByTestId('pdf-ocr-review')).toHaveTextContent('1 uncertain line highlighted')
    const uncertainInput = screen.getByTestId('pdf-ocr-line-uncertain') as HTMLInputElement
    await user.click(screen.getByTestId('pdf-ocr-next-uncertain'))
    expect(document.activeElement).toBe(uncertainInput)

    await user.clear(uncertainInput)
    await user.type(uncertainInput, 'Morgan Holland')
    expect(screen.queryByTestId('pdf-ocr-next-uncertain')).not.toBeInTheDocument()
    expect(screen.getByTestId('pdf-ocr-review')).toHaveTextContent(
      'all recognized lines look clear',
    )

    await user.click(screen.getByTestId('pdf-searchable-save'))
    expect(onSaveReviewed).toHaveBeenCalledTimes(1)
    expect(onSaveReviewed.mock.calls[0]?.[0]?.[0]?.lines[1]?.text).toBe('Morgan Holland')
  })

  it('advances to the next uncertain line after a correction and wraps across pages', async () => {
    const user = userEvent.setup()
    const line = (text: string) => ({
      text,
      x: 0.1,
      y: 0.1,
      width: 0.5,
      height: 0.04,
      confidence: 0,
    })
    render(
      <ControlledSearchable
        initial={{
          skipped: 0,
          pages: [
            { pageIndex: 0, lines: [line('One'), line('Two')] },
            { pageIndex: 2, lines: [line('Three')] },
          ],
        }}
        onSaveReviewed={vi.fn()}
      />,
    )
    const next = screen.getByTestId('pdf-ocr-next-uncertain')
    await user.click(next)
    expect(screen.getByDisplayValue('One')).toHaveFocus()
    await user.keyboard('Corrected')
    await user.click(next)
    expect(screen.getByDisplayValue('Two')).toHaveFocus()
    await user.click(next)
    expect(screen.getByDisplayValue('Three')).toHaveFocus()
    await user.click(next)
    expect(screen.getByDisplayValue('Two')).toHaveFocus()
  })

  it('shows neutral copy when lines have no confidence scores and disables save when blank', async () => {
    const user = userEvent.setup()
    render(
      <ControlledSearchable
        initial={{
          skipped: 0,
          pages: [
            {
              pageIndex: 0,
              lines: [{ text: 'Mac line', x: 0.1, y: 0.1, width: 0.5, height: 0.04 }],
            },
          ],
        }}
        onSaveReviewed={vi.fn()}
      />,
    )

    expect(screen.getByTestId('pdf-ocr-review')).toHaveTextContent(
      'review or edit recognized lines below',
    )
    const input = screen.getByTestId('pdf-ocr-line') as HTMLInputElement
    await user.clear(input)
    expect(screen.getByTestId('pdf-searchable-save')).toBeDisabled()
  })
})
