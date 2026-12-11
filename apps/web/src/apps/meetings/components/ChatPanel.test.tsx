import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { closeAssistant, takeDraft, takePrompt } from '../../../components/assistant/state'
import { ChatPanel, citationText } from './ChatPanel'

afterEach(() => {
  takePrompt()
  takeDraft()
  closeAssistant()
})

function renderDock(variant: 'dock' | 'page' = 'dock') {
  render(
    <MemoryRouter>
      <ChatPanel
        variant={variant}
        scope={{ space: 'team', meetingPath: 'meetings/2026/12/standup.md' }}
        placeholder="Ask about this meeting"
      />
    </MemoryRouter>,
  )
}

describe('recipes on a meeting note (PLAN-recipes R10)', () => {
  it('shows only the meeting recipes; one opens Ask with it, a blank waits to be finished', async () => {
    renderDock()
    const chips = await screen.findAllByTestId('recipe-chip')
    expect(chips.map((c) => c.textContent)).toEqual([
      'Draft a follow-up email',
      'What did we decide about…',
    ])
    await userEvent.click(chips[0] as HTMLElement)
    expect(takePrompt()).toMatch(/^Draft a short follow-up email/)
    await userEvent.click(screen.getByRole('button', { name: 'What did we decide about…' }))
    expect(takeDraft()).toBe('What did we decide about ')
  })

  it('lists every recipe after a / in its box and runs the picked one in Ask', async () => {
    renderDock()
    await screen.findAllByTestId('recipe-chip')
    const box = screen.getByTestId('meeting-chat-input')
    await userEvent.type(box, '/open')
    expect(screen.getAllByTestId('recipe-slash-item').map((i) => i.textContent)).toEqual([
      '/My open to-dos',
    ])
    await userEvent.keyboard('{Enter}')
    expect(takePrompt()).toMatch(/^List my open tasks/)
    expect(box).toHaveValue('')
  })

  it('has no chips on the Ask across meetings page', async () => {
    renderDock('page')
    await userEvent.type(screen.getByTestId('meeting-chat-input'), '/')
    expect(await screen.findAllByTestId('recipe-slash-item')).toHaveLength(4)
    expect(screen.queryByTestId('recipe-chip')).not.toBeInTheDocument()
  })
})

describe('citation lines', () => {
  it('read as plain text, without the Markdown of the file they quote', () => {
    expect(citationText('[00:01:02] **Them:** On pricing, annual works.')).toBe(
      '[00:01:02] Them: On pricing, annual works.',
    )
    expect(citationText('- Dana walked through the __rollout__ plan.')).toBe(
      'Dana walked through the rollout plan.',
    )
    expect(citationText('## Next steps')).toBe('Next steps')
    expect(citationText('3 * 4 = 12')).toBe('3 * 4 = 12')
  })
})
