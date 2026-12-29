import type { LinkGraph } from '@hotsauce/format'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mentionsApi } from '../../../api/mentions'
import GraphPage from './GraphPage'

vi.mock('../../../state/session', () => ({
  useSession: () => ({
    spaces: [
      { name: 'team', kind: 'team' },
      { name: 'ada', kind: 'personal' },
    ],
    spaceLabel: (name: string) => (name === 'team' ? 'Team' : 'Personal'),
  }),
}))
vi.mock('../../../components/AppShell', () => ({
  useShell: () => ({ compact: false, openDrawer: () => {} }),
}))

const GRAPH: LinkGraph = {
  nodes: [
    { space: 'team', path: 'docs/plan.md', title: 'Q4 plan', kind: 'docs', links: 2 },
    { space: 'team', path: 'meetings/call.md', title: 'Launch call', kind: 'meeting', links: 1 },
    { space: 'ada', path: 'docs/diary.md', title: 'Diary', kind: 'docs', links: 1 },
    { space: 'team', path: 'docs/lonely.md', title: 'Lonely', kind: 'docs', links: 0 },
  ],
  lines: [
    [0, 1],
    [0, 2],
  ],
  more: false,
}

function show(at = '/docs/graph', graph = GRAPH) {
  vi.spyOn(mentionsApi, 'graph').mockResolvedValue(graph)
  render(
    <MemoryRouter initialEntries={[at]}>
      <GraphPage />
      <Back />
    </MemoryRouter>,
  )
}
let navigateTo: (by: number) => void = () => {}
function Back() {
  const navigate = useNavigate()
  navigateTo = (by) => void navigate(by)
  return null
}
const picture = (name: RegExp) => screen.findByRole('img', { name })

afterEach(() => vi.restoreAllMocks())

describe('GraphPage', () => {
  it('shows every page, and fewer as they are narrowed down', async () => {
    const user = userEvent.setup()
    show()
    await picture(/^Graph of 4 pages and 2 links/)
    await user.click(screen.getByTestId('graph-alone'))
    await picture(/^Graph of 3 pages and 2 links/)
    await user.click(screen.getByRole('button', { name: 'Meetings' }))
    await picture(/^Graph of 2 pages and 1 link\b/)
    await user.selectOptions(screen.getByTestId('graph-space'), 'Team')
    expect(await screen.findByTestId('graph-said')).toHaveTextContent('No page fits')
  })

  it('finds a page by its name, with a link the keyboard can open', async () => {
    const user = userEvent.setup()
    show()
    await picture(/4 pages/)
    await user.type(screen.getByRole('searchbox', { name: 'Find a page' }), 'plan')
    expect(screen.getByRole('link', { name: 'Q4 plan' })).toHaveAttribute(
      'href',
      '/docs/team/docs/plan.md',
    )
    expect(screen.queryByRole('link', { name: 'Lonely' })).toBeNull()
  })

  it('shows the pages around one, further out when asked', async () => {
    const user = userEvent.setup()
    show(`/docs/graph?around=${encodeURIComponent('ada:docs/diary.md')}`)
    await picture(/^Graph of 2 pages and 1 link\b/)
    expect(screen.getByTestId('graph-around')).toHaveTextContent('Around Diary')
    await user.selectOptions(screen.getByTestId('graph-steps'), '2 links')
    await picture(/^Graph of 3 pages and 2 links/)
    await user.click(screen.getByRole('link', { name: 'Show every page' }))
    await picture(/^Graph of 4 pages/)
  })

  it('lists what is around a page, whatever the whole graph was narrowed to', async () => {
    const user = userEvent.setup()
    show()
    await picture(/4 pages/)
    await user.type(screen.getByTestId('graph-words'), 'zzz')
    expect(await screen.findByTestId('graph-said')).toBeVisible()
    cleanup()
    show(`/docs/graph?around=${encodeURIComponent('team:docs/plan.md')}`)
    await picture(/^Graph of 3 pages/)
    const near = within(screen.getByRole('list', { name: 'Pages shown' }))
    expect(near.getAllByRole('link').map((a) => a.textContent)).toEqual(['Launch call', 'Diary'])
    await user.click(screen.getByRole('link', { name: 'Show every page' }))
    await user.type(await screen.findByTestId('graph-words'), 'lonely')
    await picture(/^Graph of 1 page /)
    act(() => navigateTo(-1))
    await picture(/^Graph of 3 pages/)
  })

  it('says so when there is nothing, and when it could not be loaded', async () => {
    const user = userEvent.setup()
    show('/docs/graph', { nodes: [], lines: [], more: false })
    expect(await screen.findByTestId('graph-said')).toHaveTextContent('Nothing to show yet')
    vi.restoreAllMocks()
    vi.spyOn(mentionsApi, 'graph').mockRejectedValueOnce(new Error('down')).mockResolvedValue(GRAPH)
    render(
      <MemoryRouter>
        <GraphPage />
      </MemoryRouter>,
    )
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    await picture(/^Graph of 4 pages/)
  })
})
