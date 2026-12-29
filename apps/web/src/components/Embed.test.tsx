import type { LinkResolution } from '@hotsauce/format'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type LinkedPage, mentionsApi } from '../api/mentions'
import { hotsauceSocket } from '../api/ws'
import { useWikiLinks } from '../hooks/useWikiLinks'
import { embedKey } from './Embed'
import ReadingView from './ReadingView'

const spaces = [
  { name: 'team', kind: 'team' },
  { name: 'ada', kind: 'personal' },
]
vi.mock('../state/session', () => ({
  useSession: () => ({ notify: vi.fn(), spaces, tree: { knownDocs: () => [] } }),
}))
afterEach(() => vi.restoreAllMocks())

const pageOf = (path: string, title: string, excerpt: string, space = 'team'): LinkedPage => ({
  item: { space, path, title, kind: 'docs' },
  headings: [],
  excerpt,
  cut: false,
})

const noImage = async () => ''
let redraw = () => {}

/** Shows `markdown` as the doc `docs/a.md`; `pages` is what each link's target opens. */
function read(markdown: string, pages: Record<string, LinkedPage>) {
  const asked = vi
    .spyOn(mentionsApi, 'page')
    .mockImplementation(async (_space, link) => pages[link.target] ?? null)
  vi.spyOn(mentionsApi, 'resolve').mockImplementation(async (space, links) =>
    links.map(({ target }): LinkResolution => {
      const page = pages[target]
      if (page) return { status: 'found', item: page.item }
      const item = { space, path: `${target}.md`, title: target, kind: 'docs' }
      return target.includes('/') ? { status: 'found', item } : { status: 'none' }
    }),
  )
  const Page = () => {
    const [, again] = useState(0)
    redraw = () => act(() => again((n) => n + 1))
    const links = useWikiLinks({ space: 'team', path: 'docs/a.md' })
    const at = useLocation().pathname
    return (
      <>
        <ReadingView
          markdown={markdown}
          space="team"
          path="docs/a.md"
          resolveImage={noImage}
          links={links}
          within={[embedKey({ space: 'team', path: 'docs/a.md' })]}
        />
        <output>{at}</output>
      </>
    )
  }
  render(
    <MemoryRouter>
      <Page />
    </MemoryRouter>,
  )
  return asked
}

describe('a page shown inside another', () => {
  it('shows its text under its name, with the lines around it', async () => {
    const asked = read('Before\n![[Budget#Costs]]\nAfter\n', {
      Budget: pageOf('docs/budget.md', 'Budget', '## Costs\n\nLots of **money**.'),
    })
    const embed = await screen.findByRole('region', { name: 'Budget' })
    await waitFor(() => expect(embed).toHaveTextContent('Lots of money.'))
    expect(screen.getByText('Before')).toBeVisible()
    expect(screen.getByText('After')).toBeVisible()
    expect(asked).toHaveBeenCalledWith('team', { target: 'Budget', heading: 'Costs' }, true)
  })

  it('is a link beside other words, or when there is nothing to show', async () => {
    read('See ![[Budget]] here.\n\n![[Nothing]]\n', {
      Budget: pageOf('docs/budget.md', 'Budget', 'Lots.'),
    })
    expect(await screen.findByRole('button', { name: 'Nothing' })).toBeVisible()
    expect(await screen.findByRole('link', { name: 'Budget' })).toBeVisible()
    expect(screen.queryByTestId('embed')).toBeNull()
  })

  it('opens the links inside it as its own page would', async () => {
    read('![[Diary]]\n', {
      Diary: pageOf('docs/diary.md', 'Diary', 'My [[docs/plan|plan]].', 'ada'),
    })
    await userEvent.click(await screen.findByText('plan'))
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('/docs/ada/docs/plan.md'),
    )
  })

  it('never shows a page inside itself', async () => {
    read('![[B]]\n', {
      A: pageOf('docs/a.md', 'A', '![[B]]'),
      B: pageOf('docs/b.md', 'B', 'In B.\n\n![[A]]\n\n![[C]]'),
      C: pageOf('docs/c.md', 'C', 'In C.\n\n![[B]]'),
    })
    expect(await screen.findByText('In C.')).toBeVisible()
    expect(await screen.findByRole('link', { name: 'A' })).toBeVisible()
    await waitFor(() => expect(screen.getAllByTestId('embed')).toHaveLength(2))
  })

  it('stays as it is when the page around it is drawn again', async () => {
    const asked = read('![[B]]\n', {
      B: pageOf('docs/b.md', 'B', 'In B.\n\n![[C]]'),
      C: pageOf('docs/c.md', 'C', 'In C.'),
    })
    const words = await screen.findByText('In C.')
    const times = asked.mock.calls.length
    for (let i = 0; i < 3; i++) redraw()
    expect(screen.getByText('In C.')).toBe(words)
    expect(asked).toHaveBeenCalledTimes(times)
  })

  it('is read again when someone saves it, and when the connection is back', async () => {
    const changed: Array<Parameters<typeof hotsauceSocket.onChanged>[0]> = []
    vi.spyOn(hotsauceSocket, 'onChanged').mockImplementation((listener) => {
      changed.push(listener)
      return () => changed.splice(changed.indexOf(listener), 1)
    })
    const pages = { B: pageOf('docs/b.md', 'B', 'First.') }
    const asked = read('![[B]]\n', {})
    asked.mockRejectedValue(new Error('offline'))
    expect(await screen.findByRole('button', { name: 'B' })).toBeVisible()
    expect(screen.queryByTestId('embed')).toBeNull()
    asked.mockImplementation(async () => pages.B)
    act(() => void window.dispatchEvent(new Event('online')))
    expect(await screen.findByText('First.')).toBeVisible()

    pages.B = pageOf('docs/b.md', 'B', 'Second.')
    act(() => {
      for (const tell of [...changed]) {
        tell({ type: 'changed', space: 'team', paths: ['docs/b.md'] } as Parameters<typeof tell>[0])
      }
    })
    expect(await screen.findByText('Second.')).toBeVisible()
  })

  it('says when there is more', async () => {
    read('![[Long]]\n', { Long: { ...pageOf('docs/l.md', 'Long', 'Start…'), cut: true } })
    expect(await screen.findByText('Open it to read the rest.')).toBeVisible()
  })
})
