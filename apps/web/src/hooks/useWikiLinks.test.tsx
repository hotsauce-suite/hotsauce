import type { LinkItem, LinkResolution } from '@hotsauce/format'
import { act, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { mentionsApi } from '../api/mentions'
import { headingFromHash } from '../lib/fileLinks'
import { type PageWikiLinks, placeFor, useWikiLinks } from './useWikiLinks'

const notify = vi.fn()
const spaces = [
  { name: 'team', kind: 'team' },
  { name: 'ada', kind: 'personal' },
] as Parameters<typeof placeFor>[2]['spaces']
const tree = { knownDocs: () => [], refreshPaths: vi.fn() }
vi.mock('../state/session', () => ({ useSession: () => ({ notify, spaces, tree }) }))
vi.mock('../state/treeStore', () => ({
  freeDocPath: async (_tree: unknown, _space: string, dir: string, stem: string) =>
    `${dir}/${stem}.md`,
}))

const item = (space: string, path: string): LinkItem => ({
  space,
  path,
  title: 'Q4 plan',
  kind: 'docs',
})

let where = ''
let hash = ''
let links: PageWikiLinks
function Page({ children }: { children?: ReactNode }) {
  ;({ pathname: where, hash } = useLocation())
  return children
}

function show(space = 'team') {
  const Harness = () => {
    links = useWikiLinks({ space })
    return <Page>{links.dialogs}</Page>
  }
  return renderHook(() => null, {
    wrapper: () => (
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    ),
  })
}

const answers = (...found: LinkResolution[]) =>
  vi.spyOn(mentionsApi, 'resolve').mockResolvedValue(found)

beforeEach(() => notify.mockReset())
afterEach(() => vi.restoreAllMocks())

describe('opening a link', () => {
  it('writes down which one was chosen, but never a personal path in a team page', async () => {
    const own = item('team', 'docs/a/q4-plan.md')
    const personal = item('ada', 'docs/q4-plan.md')
    answers({ status: 'many', items: [own, personal] })
    for (const [index, written] of [
      [0, ['docs/a/q4-plan']],
      [1, []],
    ] as const) {
      const pin = vi.fn()
      const { unmount } = show()
      act(() => links.openWikiLink({ target: 'Q4 plan' }, { newTab: false, pin }))
      const choices = await screen.findAllByRole('button', { name: /Q4 plan/ })
      await userEvent.click(choices[index] as HTMLElement)
      expect(pin.mock.calls.flat()).toEqual(written)
      expect(where).toBe(index === 0 ? '/docs/team/docs/a/q4-plan.md' : '/docs/ada/docs/q4-plan.md')
      unmount()
    }
  })

  it('makes one doc for a double click on a name with no page', async () => {
    answers({ status: 'none' })
    const put = vi
      .spyOn(api, 'putFile')
      .mockResolvedValue({ status: 'committed' } as Awaited<ReturnType<typeof api.putFile>>)
    show()
    act(() => {
      links.openWikiLink({ target: 'Hiring plan' }, { newTab: false })
      links.openWikiLink({ target: 'Hiring plan' }, { newTab: false })
    })
    await waitFor(() => expect(where).toBe('/docs/team/docs/hiring-plan.md'))
    expect(put).toHaveBeenCalledTimes(1)
  })

  it('opens what it already knew when offline, and makes nothing', async () => {
    answers({ status: 'found', item: item('team', 'docs/q4-plan.md') })
    const put = vi.spyOn(api, 'putFile')
    show()
    await act(() => links.wikiLinks.ask({ target: 'Q4 plan' }))
    vi.spyOn(mentionsApi, 'resolve').mockRejectedValue(new Error('You’re offline.'))
    act(() => links.openWikiLink({ target: 'Q4 plan' }, { newTab: false }))
    await waitFor(() => expect(where).toBe('/docs/team/docs/q4-plan.md'))
    act(() => links.openWikiLink({ target: 'Never seen' }, { newTab: false }))
    await waitFor(() => expect(notify).toHaveBeenCalledWith('You’re offline.'))
    expect(put).not.toHaveBeenCalled()
  })
})

describe('a link to a heading', () => {
  it('opens the page there, or jumps within the same page', async () => {
    answers({ status: 'found', item: item('team', 'docs/q4-plan.md') })
    show()
    act(() => links.openWikiLink({ target: 'Q4 plan', heading: 'Next steps' }, { newTab: false }))
    await waitFor(() => expect(where).toBe('/docs/team/docs/q4-plan.md'))
    expect(headingFromHash(hash)).toBe('Next steps')
    act(() => links.openWikiLink({ target: '', heading: 'Risks & 100%' }, { newTab: false }))
    expect(where).toBe('/docs/team/docs/q4-plan.md')
    expect(headingFromHash(hash)).toBe('Risks & 100%')
  })
})

describe('resting on a link', () => {
  const page = (excerpt: string) =>
    vi.spyOn(mentionsApi, 'page').mockResolvedValue({
      item: item('team', 'docs/q4-plan.md'),
      headings: [],
      excerpt,
      cut: false,
    })

  it('shows the start of what it opens, and goes with the pointer', async () => {
    const asked = page('# Q4 plan\n\nShip the pilot.')
    show()
    const el = document.body.appendChild(document.createElement('a'))
    act(() => links.previewLink({ target: 'Q4 plan' }, el))
    expect(asked).not.toHaveBeenCalled()
    const card = await screen.findByTestId('link-preview')
    expect(await screen.findByText('Ship the pilot.')).toBeVisible()
    // Its title once, at the top.
    expect(card.textContent?.match(/Q4 plan/g)).toHaveLength(1)
    act(() => links.previewLink(null))
    await waitFor(() => expect(screen.queryByTestId('link-preview')).toBeNull())
    el.remove()
  })

  it('opens links in the preview as the page they are written on would', async () => {
    vi.spyOn(mentionsApi, 'page').mockResolvedValue({
      item: item('ada', 'docs/diary.md'),
      headings: [],
      excerpt: 'See [[docs/plan|the plan]] and [[#Risks|risks]].',
      cut: false,
    })
    const asked = vi
      .spyOn(mentionsApi, 'resolve')
      .mockImplementation(async (space, links) =>
        links.map(() => ({ status: 'found', item: item(space, 'docs/plan.md') })),
      )
    const el = document.body.appendChild(document.createElement('a'))
    for (const [words, path] of [
      ['the plan', '/docs/ada/docs/plan.md'],
      ['risks', '/docs/ada/docs/diary.md'],
    ] as const) {
      const { unmount } = show('team')
      act(() => links.previewLink({ target: 'Diary' }, el))
      await userEvent.click(await screen.findByText(words))
      await waitFor(() => expect(where).toBe(path))
      unmount()
    }
    expect(headingFromHash(hash)).toBe('Risks')
    expect(asked.mock.calls.every(([space]) => space === 'ada')).toBe(true)
    el.remove()
  })

  it('shows nothing when the pointer only passes over, or the member can’t open it', async () => {
    const asked = page('Text')
    show()
    const el = document.body.appendChild(document.createElement('a'))
    act(() => {
      links.previewLink({ target: 'Q4 plan' }, el)
      links.previewLink(null)
    })
    await new Promise((r) => setTimeout(r, 600))
    expect(asked).not.toHaveBeenCalled()
    asked.mockResolvedValue(null)
    act(() => links.previewLink({ target: 'Q4 plan' }, el))
    await waitFor(() => expect(asked).toHaveBeenCalled())
    expect(screen.queryByTestId('link-preview')).toBeNull()
    el.remove()
  })
})

describe('placeFor', () => {
  const place = (target: string, text?: string) =>
    placeFor({ target, ...(text ? { text } : {}) }, 'team', { spaces })
  it('files a new doc under docs, titled with the link’s words', () => {
    expect(place('Hiring plan')).toEqual({
      space: 'team',
      dir: 'docs',
      stem: 'hiring-plan',
      title: 'Hiring plan',
    })
    expect(place('docs/q4-plan', 'Q4 plan')).toMatchObject({ dir: 'docs', title: 'Q4 plan' })
    expect(place('ada/Projects/New thing')).toMatchObject({
      space: 'ada',
      dir: 'docs/projects',
      stem: 'new-thing',
    })
  })
  it('makes nothing for a meeting, person or clip that is gone', () => {
    for (const target of ['meetings/x', 'people/a@b.test', 'clips/c1', '../..']) {
      expect(place(target), target).toBeNull()
    }
  })
})

describe('text on its way to a team page', () => {
  const diary: LinkResolution = {
    status: 'found',
    item: { ...item('ada', 'docs/diary.md'), title: 'Diary' },
  }

  it('asks once about paths to something personal', async () => {
    const resolve = answers(diary)
    show('ada')
    const text = 'Read [[ada/docs/diary|Diary]]'
    const first = links.allowText(text, 'team')
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(await first).toBe(false)
    const second = links.allowText(text, 'team')
    await userEvent.click(await screen.findByRole('button', { name: 'Link it' }))
    expect(await second).toBe(true)
    expect(await links.allowText(text, 'team')).toBe(true)
    expect(resolve).toHaveBeenCalledWith('ada', [{ target: 'ada/docs/diary', text: 'Diary' }])
  })

  it('has nothing to ask about names, team pages or a personal task', async () => {
    const resolve = answers({ status: 'found', item: item('team', 'docs/q4-plan.md') })
    show('ada')
    expect(await links.allowText('[[ada/docs/diary]]', 'ada')).toBe(true)
    expect(await links.allowText('Read [[Diary]]', 'team')).toBe(true)
    expect(resolve).not.toHaveBeenCalled()
    expect(await links.allowText('Read [[team/docs/q4-plan]]', 'team')).toBe(true)
  })

  it('makes no doc for a path that is gone when the text can’t follow a move', async () => {
    answers({ status: 'none' })
    const put = vi.spyOn(api, 'putFile')
    show()
    act(() =>
      links.openWikiLink(
        { target: 'docs/old', text: 'Plan' },
        { newTab: false, onlyIfThere: true },
      ),
    )
    await waitFor(() => expect(notify).toHaveBeenCalledWith('That’s gone, or it was never here.'))
    expect(put).not.toHaveBeenCalled()
  })
})
