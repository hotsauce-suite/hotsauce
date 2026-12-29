import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type MentionList, type MentionPage, mentionsApi } from '../api/mentions'
import { Mentions } from './Mentions'

const notify = vi.fn()
vi.mock('../state/session', () => ({
  useSession: () => ({
    notify,
    spaces: [
      { name: 'team', kind: 'team' },
      { name: 'ada', kind: 'personal' },
    ],
  }),
}))

const page = (over: Partial<MentionPage> = {}): MentionPage => ({
  space: 'team',
  path: 'docs/launch.md',
  title: 'Launch',
  kind: 'docs',
  date: '2026-12-01',
  mentions: [{ at: 4, words: 'Q4 plan', before: 'See ', match: 'Q4 plan', after: ' first.' }],
  canLink: true,
  ...over,
})

function show(found: MentionList, space = 'team') {
  vi.spyOn(mentionsApi, 'list').mockResolvedValue(found)
  return render(
    <MemoryRouter>
      <Mentions space={space} path="docs/q4-plan.md" />
    </MemoryRouter>,
  )
}

beforeEach(() => notify.mockReset())
afterEach(() => vi.restoreAllMocks())

describe('Mentions', () => {
  it('shows nothing when nobody mentions the page', async () => {
    show({ linked: [], unlinked: [] })
    await waitFor(() => expect(mentionsApi.list).toHaveBeenCalledWith('team', 'docs/q4-plan.md'))
    expect(screen.queryByTestId('mentions')).toBeNull()
  })

  it('shows the pages that link here, with the words around each link', async () => {
    show({ linked: [page()], unlinked: [] })
    const section = await screen.findByTestId('mentions')
    expect(within(section).getByRole('link', { name: 'Launch' })).toHaveAttribute(
      'href',
      '/docs/team/docs/launch.md',
    )
    expect(section).toHaveTextContent('See Q4 plan first.')
    expect(section).not.toHaveTextContent('Unlinked mentions')
    expect(within(section).queryByRole('button', { name: 'Link' })).toBeNull()
  })

  it('turns an unlinked mention into a link', async () => {
    show({ linked: [], unlinked: [page()] })
    const link = vi.spyOn(mentionsApi, 'link').mockResolvedValue({ ok: true })
    await userEvent.click(await screen.findByText('Unlinked mentions'))
    await userEvent.click(screen.getByRole('button', { name: 'Link' }))
    expect(link).toHaveBeenCalledWith({
      item: { space: 'team', path: 'docs/q4-plan.md' },
      page: { space: 'team', path: 'docs/launch.md' },
      at: 4,
      words: 'Q4 plan',
    })
    await waitFor(() => expect(mentionsApi.list).toHaveBeenCalledTimes(2))
  })

  it('asks before a team page links to something personal', async () => {
    show({ linked: [], unlinked: [page()] }, 'ada')
    const link = vi.spyOn(mentionsApi, 'link').mockResolvedValue({ ok: true })
    await userEvent.click(await screen.findByText('Unlinked mentions'))
    await userEvent.click(screen.getByRole('button', { name: 'Link' }))
    expect(link).not.toHaveBeenCalled()
    await userEvent.click(await screen.findByRole('button', { name: 'Link it' }))
    await waitFor(() => expect(link).toHaveBeenCalled())
  })

  it('says why when the page changed meanwhile', async () => {
    show({ linked: [], unlinked: [page()] })
    vi.spyOn(mentionsApi, 'link').mockRejectedValue(new Error('That page has changed. Try again.'))
    await userEvent.click(await screen.findByText('Unlinked mentions'))
    await userEvent.click(screen.getByRole('button', { name: 'Link' }))
    await waitFor(() => expect(notify).toHaveBeenCalledWith('That page has changed. Try again.'))
  })
})
