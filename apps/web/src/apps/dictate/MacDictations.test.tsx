import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dictationApi } from '../../api/dictation'
import { DICTATIONS_CHANGED, parseMacDictations } from '../../lib/macDictations'
import { FakeMac, sampleDictations } from '../../test/fakeMac'
import { duration, MacDictations, RECENT_KEY } from './MacDictations'

// docs/PLAN-dictations-page.md R1–R5, R9, against a stand-in for the Mac app's bridge.

const withHistory = (history = sampleDictations()) => {
  const mac = new FakeMac()
  mac.dictations = history
  return mac
}

describe('Dictate → On this Mac', () => {
  beforeEach(() => {
    vi.spyOn(dictationApi, 'words').mockResolvedValue({
      mine: [],
      team: [],
      account: 'sam@example.com',
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('is not there in a browser, or in a Mac app that has no history to share (R1)', async () => {
    const { container } = render(<MacDictations bridge={null} />)
    expect(container).toBeEmptyDOMElement()

    const older = new FakeMac()
    render(<MacDictations bridge={older} />)
    await waitFor(() => expect(older.requests.some((r) => r.type === 'dictations')).toBe(true))
    await waitFor(() => expect(screen.queryByTestId('mac-dictations')).toBeNull())
  })

  it('shows the Mac’s numbers, sources, month and newest dictations (R1–R4)', async () => {
    const mac = withHistory()
    render(<MacDictations bridge={mac} />)
    const section = await screen.findByTestId('mac-dictations')
    const tiles = await within(section).findByTestId('mac-dictations-tiles')
    // 30 days by default: two of the three dictations.
    expect(within(tiles).getByText('2 dictations')).toBeInTheDocument()
    expect(within(section).getByTestId('mac-dictations-sources')).toHaveTextContent('Slack')
    expect(within(section).getByTestId('mac-dictations-month')).toHaveTextContent('1 active day')

    const list = within(section).getByTestId('mac-dictations-list')
    const rows = within(list).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Shipping Dictate'),
      expect.stringContaining('Draft the hiring plan'),
      expect.stringContaining('Running ten minutes late'),
    ])
    expect(rows[1]).toHaveTextContent('as spoken')
    expect(rows[2]).toHaveTextContent('on this Mac')
    // The icon the Mac drew, for apps it has one for.
    expect(rows[0]?.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png/)
  })

  it('counts the range picked, and searches the text and app (R2)', async () => {
    const user = userEvent.setup()
    const mac = withHistory()
    render(<MacDictations bridge={mac} />)
    const tiles = await screen.findByTestId('mac-dictations-tiles')
    await user.click(screen.getByRole('button', { name: '7 days' }))
    await waitFor(() => expect(within(tiles).getByText('2 dictations')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'All' }))
    await waitFor(() => expect(within(tiles).getByText('3 dictations')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    expect(mac.requests.filter((r) => r.type === 'dictations').at(-1)).toEqual({
      type: 'dictations',
      range: 'all',
      search: '',
    })

    await user.type(screen.getByRole('searchbox', { name: 'Search dictations' }), 'notes')
    await waitFor(() =>
      expect(
        within(screen.getByTestId('mac-dictations-list')).getAllByRole('listitem'),
      ).toHaveLength(1),
    )
    await user.clear(screen.getByRole('searchbox', { name: 'Search dictations' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search dictations' }), 'zebra')
    expect(await screen.findByTestId('mac-dictations-empty')).toHaveTextContent(
      'Nothing matches “zebra”',
    )
  })

  it('copies and pastes through the Mac (R3)', async () => {
    const user = userEvent.setup()
    const mac = withHistory()
    render(<MacDictations bridge={mac} />)
    await screen.findByTestId('mac-dictations-list')
    await user.click(screen.getAllByRole('button', { name: 'Copy dictation from Slack' })[0]!)
    expect(mac.copied).toEqual(['Shipping Dictate to the team today'])
    expect(await screen.findByText('Copied')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Paste dictation from Notes' }))
    expect(mac.pasted).toEqual(['Draft the hiring plan'])

    // Cleared on the Mac in the meantime: says so, does nothing.
    mac.dictations = []
    await user.click(screen.getByRole('button', { name: 'Paste dictation from Notes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t')
    expect(mac.pasted).toHaveLength(1)
  })

  it('reads again when the Mac says its history changed, and on focus (R5, R9)', async () => {
    const mac = withHistory([])
    render(<MacDictations bridge={mac} />)
    expect(await screen.findByTestId('mac-dictations-empty')).toHaveTextContent(
      'Hold your dictation shortcut',
    )
    mac.dictations = sampleDictations()
    act(() => {
      window.dispatchEvent(new Event(DICTATIONS_CHANGED))
    })
    expect(await screen.findByTestId('mac-dictations-list')).toBeInTheDocument()
    mac.dictations = []
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(await screen.findByTestId('mac-dictations-empty')).toBeInTheDocument()
  })

  it('retries a dictation in place as Clean up (Careful), Write it out, As spoken, and Switch back', async () => {
    const user = userEvent.setup()
    const mac = withHistory()
    render(<MacDictations bridge={mac} />)
    await screen.findByTestId('mac-dictations-list')

    const tryBtn = screen.getAllByRole('button', { name: 'Try again for Slack' })[0]!
    await user.click(tryBtn)
    await user.click(screen.getByRole('menuitem', { name: 'Write it out' }))

    // Updates in place from the saved raw transcript, shaped for Slack.
    expect(
      await screen.findByText('Written out for Slack: uh shipping dictate to the team today'),
    ).toBeInTheDocument()
    // Copy immediately copies the updated version.
    await user.click(screen.getAllByRole('button', { name: 'Copy dictation from Slack' })[0]!)
    expect(mac.copied).toEqual(['Written out for Slack: uh shipping dictate to the team today'])

    // Try Clean up (Careful) from raw.
    await user.click(screen.getAllByRole('button', { name: 'Try again for Slack' })[0]!)
    await user.click(screen.getByRole('menuitem', { name: 'Clean up (Careful)' }))
    expect(
      await screen.findByText('Uh shipping dictate to the team today. (careful)'),
    ).toBeInTheDocument()

    // Switch to As spoken locally without hitting the server.
    await user.click(screen.getAllByRole('button', { name: 'Try again for Slack' })[0]!)
    await user.click(screen.getByRole('menuitem', { name: 'As spoken' }))
    expect(await screen.findByText('uh shipping dictate to the team today')).toBeInTheDocument()

    // Switch back to what was originally saved.
    await user.click(screen.getAllByRole('button', { name: 'Try again for Slack' })[0]!)
    await user.click(screen.getByRole('menuitem', { name: 'Switch back' }))
    expect(await screen.findByText('Shipping Dictate to the team today')).toBeInTheDocument()

    // Older row without raw hides "As spoken" and still offers Clean up (Careful) / Write it out.
    await user.click(screen.getByRole('button', { name: 'Try again for Notes' }))
    expect(screen.queryByRole('menuitem', { name: 'As spoken' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Clean up (Careful)' })).toBeInTheDocument()
  })

  it('hides unowned rows and drops already loaded rows when the web account changes', async () => {
    const mac = withHistory()
    render(<MacDictations bridge={mac} />)
    await screen.findByTestId('mac-dictations-list')
    vi.mocked(dictationApi.words).mockResolvedValue({
      mine: [],
      team: [],
      account: 'other@example.com',
    })
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(screen.queryByTestId('mac-dictations')).toBeNull())
    expect(screen.queryByText('Shipping Dictate to the team today')).toBeNull()
  })

  it('refuses stale clipboard actions and local restores after an account change', async () => {
    const user = userEvent.setup()
    const mac = withHistory()
    render(<MacDictations bridge={mac} />)
    await screen.findByTestId('mac-dictations-list')
    mac.settings.account = 'other@example.com'
    await user.click(screen.getAllByRole('button', { name: 'Copy dictation from Slack' })[0]!)
    await user.click(screen.getByRole('button', { name: 'Paste dictation from Notes' }))
    await user.click(screen.getAllByRole('button', { name: 'Try again for Slack' })[0]!)
    await user.click(screen.getByRole('menuitem', { name: 'As spoken' }))
    expect(await screen.findByText(/original account/)).toBeInTheDocument()
    expect(mac.copied).toEqual([])
    expect(mac.pasted).toEqual([])
    expect(mac.requests.some((r) => r.type === 'updateDictation')).toBe(false)
  })

  it.each(['Mac', 'web', 'legacy'])('blocks a mismatched %s account', async (side) => {
    const user = userEvent.setup()
    const mac = withHistory()
    const clean = vi.spyOn(dictationApi, 'clean')
    render(<MacDictations bridge={mac} />)
    await screen.findByTestId('mac-dictations-list')
    if (side === 'Mac') mac.settings.account = 'other@example.com'
    if (side === 'legacy') mac.settings.account = null
    if (side === 'web') {
      vi.mocked(dictationApi.words).mockResolvedValueOnce({
        mine: [],
        team: [],
        account: 'other@example.com',
      })
    }
    await user.click(screen.getAllByRole('button', { name: 'Try again for Slack' })[0]!)
    await user.click(screen.getByRole('menuitem', { name: 'Write it out' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('original account')
    expect(clean).not.toHaveBeenCalled()
  })

  it('shows a clear alert when the Mac refuses to update a retried dictation', async () => {
    const user = userEvent.setup()
    const mac = withHistory()
    mac.refuse.add('updateDictation')
    render(<MacDictations bridge={mac} />)
    await screen.findByTestId('mac-dictations-list')
    await user.click(screen.getAllByRole('button', { name: 'Try again for Slack' })[0]!)
    await user.click(screen.getByRole('menuitem', { name: 'As spoken' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t update')
  })

  it.each([
    ['Clean up (Careful)', 'Couldn’t clean that up'],
    ['Write it out', 'Couldn’t write that out'],
  ])('keeps the existing row untouched on a %s fallback', async (name, message) => {
    const user = userEvent.setup()
    const spy = vi.spyOn(dictationApi, 'clean').mockResolvedValueOnce({
      text: 'uh shipping dictate',
      raw: 'uh shipping dictate',
      cleaned: false,
    })
    try {
      const mac = withHistory()
      render(<MacDictations bridge={mac} />)
      await screen.findByTestId('mac-dictations-list')
      await user.click(screen.getAllByRole('button', { name: 'Try again for Slack' })[0]!)
      await user.click(screen.getByRole('menuitem', { name }))
      expect(await screen.findByRole('alert')).toHaveTextContent(message)
      expect(screen.getByText('Shipping Dictate to the team today')).toBeInTheDocument()
      expect(mac.requests.some((r) => r.type === 'updateDictation')).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('collapses Recent dictations from its header and remembers it (R10)', async () => {
    const user = userEvent.setup()
    const first = render(<MacDictations bridge={withHistory()} />)
    const header = await screen.findByRole('button', { name: 'Recent dictations' })
    // Open by default.
    expect(header).toHaveAttribute('aria-expanded', 'true')
    await screen.findByTestId('mac-dictations-list')
    await user.click(header)
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('mac-dictations-list')).toBeNull()
    expect(screen.queryByRole('searchbox', { name: 'Search dictations' })).toBeNull()
    // The numbers above stay.
    expect(screen.getByTestId('mac-dictations-tiles')).toBeInTheDocument()
    first.unmount()

    // Closed again next time.
    render(<MacDictations bridge={withHistory()} />)
    const again = await screen.findByRole('button', { name: 'Recent dictations' })
    expect(again).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('mac-dictations-list')).toBeNull()
    await user.click(again)
    expect(await screen.findByTestId('mac-dictations-list')).toBeInTheDocument()
    expect(localStorage.getItem(RECENT_KEY)).toBeNull()
  })
})

describe('parseMacDictations', () => {
  const good = () => ({
    range: 'week',
    stats: {
      dictations: 1,
      totalWords: 3,
      timeSavedMinutes: 0.05,
      averageWPM: 120,
      topApps: [{ name: 'Slack', bundle: null, words: 3 }],
    },
    month: {
      start: 1_700_000_000_000,
      leadingBlanks: 2,
      days: [{ words: 3, level: 4 }],
      activeDays: 1,
    },
    total: 1,
    matched: 1,
    records: [
      {
        id: 'x',
        date: 1_700_000_000_000,
        text: 'one two three',
        app: null,
        bundle: null,
        cleaned: true,
        onDevice: false,
      },
    ],
    icons: { a: 'data:image/png;base64,AAAA', b: 'https://example.com/x.png' },
  })

  it('keeps only data-URL icons the Mac drew', () => {
    expect(parseMacDictations(good())?.icons).toEqual({ a: 'data:image/png;base64,AAAA' })
  })

  it('refuses any answer with a field of the wrong kind', () => {
    const paths: [string[], unknown][] = [
      [['range'], 'year'],
      [['total'], -1],
      [['stats', 'totalWords'], 1.5],
      [['stats', 'timeSavedMinutes'], Number.NaN],
      [['month', 'leadingBlanks'], 7],
      [['month', 'days'], [{ words: 1, level: 5 }]],
      [['records'], [{ id: 'x' }]],
      [['records', '0', 'raw'], 42],
      [['records', '0', 'originalText'], 42],
      [['records', '0', 'originalCleaned'], 'yes'],
      [['icons'], []],
    ]
    for (const [path, value] of paths) {
      const reply = good() as Record<string, unknown>
      let at = reply
      for (const key of path.slice(0, -1)) at = at[key] as Record<string, unknown>
      at[path.at(-1)!] = value
      expect(parseMacDictations(reply), path.join('.')).toBeNull()
    }
  })

  it('never throws, whatever the Mac answers', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const parsed = parseMacDictations(value)
        expect(parsed === null || typeof parsed === 'object').toBe(true)
      }),
    )
  })
})

describe('duration', () => {
  it('reads like the Mac window did', () => {
    expect(duration(0.5)).toBe('30 s')
    expect(duration(12.4)).toBe('12 min')
    expect(duration(90)).toBe('1.5 h')
  })
})
