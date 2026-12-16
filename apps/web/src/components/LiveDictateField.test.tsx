import { render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it } from 'vitest'
import type { LiveDictationState } from '../lib/dictationStream'
import { type LiveAnchor, LiveDictateField } from './LiveDictateField'

function Harness({
  value,
  live,
  anchor = null,
}: {
  value: string
  live: LiveDictationState | null
  anchor?: LiveAnchor | null
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  return (
    <LiveDictateField value={value} live={live} anchor={anchor} textareaRef={ref}>
      <textarea ref={ref} value={value} readOnly data-testid="box" />
    </LiveDictateField>
  )
}

describe('LiveDictateField', () => {
  it('renders nothing extra when idle', () => {
    render(<Harness value="Hello" live={null} />)
    expect(screen.queryByTestId('dictate-live-overlay')).toBeNull()
    expect(screen.getByTestId('box').dataset.dictateLive).toBeUndefined()
  })

  it('renders live dictated words in muted grey at the cursor and hides underlying textarea text', () => {
    render(
      <Harness
        value="How can we make it live."
        live={{ committed: 'For example,', interim: 'here it is' }}
        anchor={{ start: 24, end: 24 }}
      />,
    )
    const box = screen.getByTestId('box')
    expect(box.dataset.dictateLive).toBe('true')
    const live = screen.getByTestId('dictate-live-text')
    expect(live.textContent).toBe(' For example, here it is')
    expect(live.className).toContain('text-ink-faint')
    expect(screen.getByTestId('dictate-live-overlay').textContent).toBe(
      'How can we make it live. For example, here it is',
    )
  })

  it('inserts live grey text in the middle of existing text with smart spacing', () => {
    render(
      <Harness
        value="Hello world"
        live={{ committed: '', interim: 'Big' }}
        anchor={{ start: 5, end: 5 }}
      />,
    )
    expect(screen.getByTestId('dictate-live-text').textContent).toBe(' big')
    expect(screen.getByTestId('dictate-live-overlay').textContent).toBe('Hello big world')
  })
})
