import type { LinkItem, LinkResolution } from '@hotsauce/format'
import { act, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { mentionsApi } from '../api/mentions'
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
let links: PageWikiLinks
function Page({ children }: { children?: ReactNode }) {
  where = useLocation().pathname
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
