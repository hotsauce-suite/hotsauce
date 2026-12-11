import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formsApi } from '../../api/forms'
import { needsYouApi } from '../../api/needsYou'
import { seedId } from '../../mocks/seed'
import { FormAnswers } from './FormAnswers'

afterEach(() => vi.restoreAllMocks())

// Opening a form's answers is reviewing them (docs/PLAN-needs-you.md R3): for the member who made
// the form it takes the form off Needs you on Today, wherever the answers were opened from.

const LUNCH = seedId('FRM', 2)

describe('the Answers tab and Needs you', () => {
  it('marks my form’s answers Done when I open them', async () => {
    const mark = vi.spyOn(needsYouApi, 'mark')
    const form = await formsApi.get('team', LUNCH)
    render(
      <MemoryRouter>
        <FormAnswers form={form} onCount={() => {}} mine />
      </MemoryRouter>,
    )
    await waitFor(() => expect(mark).toHaveBeenCalledWith(`form:team:${LUNCH}`, { action: 'done' }))
  })

  it('leaves someone else’s form alone', async () => {
    const mark = vi.spyOn(needsYouApi, 'mark')
    const form = await formsApi.get('team', LUNCH)
    render(
      <MemoryRouter>
        <FormAnswers form={form} onCount={() => {}} />
      </MemoryRouter>,
    )
    expect(await screen.findAllByText(/Tacos|Noodle bowls/)).not.toHaveLength(0)
    expect(mark).not.toHaveBeenCalled()
  })
})
