import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { formsApi } from '../../api/forms'
import { seedId } from '../../mocks/seed'
import Invites from './Invites'

vi.mock('../../state/session', () => ({
  useSession: () => ({
    spaces: [
      { name: 'team', kind: 'team', label: 'Team' },
      { name: 'mine', kind: 'personal', label: 'Mine' },
    ],
    spaceLabel: (s: string) => s,
  }),
}))
afterEach(() => vi.restoreAllMocks())

it('previews the design, defaults to personal and counts only confirmed seats', async () => {
  const sample = await formsApi.get('team', seedId('FRM', 2))
  const invite = vi
    .spyOn(formsApi, 'invite')
    .mockImplementation(async (space, title, invitation, description) => ({
      ...sample,
      space,
      title,
      invitation,
      description,
      access: 'public',
      publicRepliesConfigured: false,
    }))
  vi.spyOn(formsApi, 'answers').mockResolvedValue({
    answers: ['Yes', 'Maybe', 'No'].map((reply) => ({
      id: reply,
      submitted: '',
      submittedBy: null,
      answers: { name: 'Sam', reply, party: '3' },
    })),
  })
  render(
    <MemoryRouter>
      <Invites />
    </MemoryRouter>,
  )
  for (const [label, value] of [
    ['Event name', 'Supper'],
    ['Hosted by', 'Lee'],
    ['Location', 'The garden'],
    ['Date', '2031-06-01'],
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  fireEvent.click(screen.getByRole('button', { name: 'Midnight' }))
  expect(screen.getByTestId('invitation').textContent).toContain('Sunday, June 1, 2031')
  fireEvent.click(screen.getByRole('button', { name: 'Create invitation' }))
  await waitFor(() =>
    expect(invite).toHaveBeenCalledWith(
      'mine',
      'Supper',
      expect.objectContaining({ theme: 'midnight', time: '18:00' }),
      '',
    ),
  )
  expect(await screen.findByText('3 attending · 3 replies')).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('Turnstile')
})
