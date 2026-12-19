import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { getLiveAssistAutoStart, setLiveAssistAutoStart } from '../liveAssistPrefs'
import { LiveAssistPane } from './LiveAssistPane'
import type { LiveAssistCard } from './useLiveAssist'

function makeCard(overrides: Partial<LiveAssistCard> = {}): LiveAssistCard {
  return {
    id: 'card-1',
    kind: 'answer',
    topic: 'Q2 pricing',
    text: '**Enterprise starts at $49/seat.**\n\n- Includes annual billing discount.',
    status: 'done',
    sources: [{ label: 'Pricing.md', href: 'hearth:team/docs/Pricing.md', kind: 'workspace' }],
    createdAt: Date.now(),
    ...overrides,
  }
}

describe('LiveAssistPane', () => {
  it('R6: shows empty listening state when enabled and triggers Answer last question / custom ask', () => {
    const onAnswerLast = vi.fn()
    const onAsk = vi.fn()
    render(
      <LiveAssistPane
        enabled
        available
        recording
        cards={[]}
        busy={false}
        error={null}
        compact={false}
        onEnable={vi.fn()}
        onDisable={vi.fn()}
        onClose={vi.fn()}
        onAnswerLast={onAnswerLast}
        onAsk={onAsk}
        onDigDeeper={vi.fn()}
        onAddToNotes={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )
    expect(screen.getByTestId('live-assist-listening')).toBeInTheDocument()
    expect(screen.getByTestId('live-assist-empty')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('live-assist-answer-last'))
    expect(onAnswerLast).toHaveBeenCalledTimes(1)

    fireEvent.change(screen.getByTestId('live-assist-input'), {
      target: { value: 'What did we decide about Q3?' },
    })
    fireEvent.click(screen.getByTestId('live-assist-send'))
    expect(onAsk).toHaveBeenCalledWith('What did we decide about Q3?')
  })

  it('R6/R8: renders cards newest-first with sources, Add to notes, Dig deeper, and dismiss', () => {
    const onAddToNotes = vi.fn()
    const onDigDeeper = vi.fn()
    const onDismiss = vi.fn()
    const newest = makeCard({ id: 'c2', kind: 'answer', topic: 'Newest card' })
    const older = makeCard({ id: 'c1', kind: 'context', topic: 'Older context', text: 'Old info' })

    render(
      <LiveAssistPane
        enabled
        available
        recording
        cards={[newest, older]}
        busy={false}
        error={null}
        compact={false}
        onEnable={vi.fn()}
        onDisable={vi.fn()}
        onClose={vi.fn()}
        onAnswerLast={vi.fn()}
        onAsk={vi.fn()}
        onDigDeeper={onDigDeeper}
        onAddToNotes={onAddToNotes}
        onDismiss={onDismiss}
      />,
    )

    const cards = screen.getAllByTestId('live-assist-card')
    expect(cards).toHaveLength(2)
    expect(cards[0]).toHaveAttribute('data-kind', 'answer')
    expect(cards[1]).toHaveAttribute('data-kind', 'context')

    const addButtons = screen.getAllByTestId('live-assist-add-notes')
    const deeperButtons = screen.getAllByTestId('live-assist-dig-deeper')
    const dismissButtons = screen.getAllByTestId('live-assist-dismiss')
    expect(addButtons[0]).toBeDefined()
    expect(deeperButtons[0]).toBeDefined()
    expect(dismissButtons[0]).toBeDefined()

    if (addButtons[0]) fireEvent.click(addButtons[0])
    expect(onAddToNotes).toHaveBeenCalledWith(newest)

    if (deeperButtons[0]) fireEvent.click(deeperButtons[0])
    expect(onDigDeeper).toHaveBeenCalledWith(newest)

    if (dismissButtons[0]) fireEvent.click(dismissButtons[0])
    expect(onDismiss).toHaveBeenCalledWith('c2')
  })

  it('shows unconfigured message when AI key is missing', () => {
    render(
      <LiveAssistPane
        enabled={false}
        available={false}
        recording
        cards={[]}
        busy={false}
        error={null}
        compact={false}
        onEnable={vi.fn()}
        onDisable={vi.fn()}
        onAnswerLast={vi.fn()}
        onAsk={vi.fn()}
        onDigDeeper={vi.fn()}
        onAddToNotes={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )
    expect(screen.getByText(/Live assist isn’t set up yet/i)).toBeInTheDocument()
  })

  it('R9: persists Live assist auto-start preference (off by default)', () => {
    window.localStorage.clear()
    expect(getLiveAssistAutoStart()).toBe(false)
    setLiveAssistAutoStart(true)
    expect(getLiveAssistAutoStart()).toBe(true)
    setLiveAssistAutoStart(false)
    expect(getLiveAssistAutoStart()).toBe(false)
  })
})
