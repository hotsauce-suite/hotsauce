import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/client'
import { setLive } from '../../apps/meetings/live/liveState'
import { DELIGHT_KEY, reloadDelight } from '../../lib/delight'
import { readSeasonal, writeSeasonal } from '../../lib/seasons'
import { renderApp } from '../../test/renderApp'

// docs/PLAN-seasonal-touches.md

const root = document.documentElement

function at(date: Date) {
  vi.useFakeTimers({ now: date, toFake: ['Date'] })
}

function lessMotion() {
  const real = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    ...real(query),
    matches: query.includes('prefers-reduced-motion'),
  }))
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setLive(null)
})

describe('seasonal touches', () => {
  it('S3, S8: in December snow falls, lights hang, Pepper wears a hat', async () => {
    at(new Date(2026, 11, 15, 10))
    renderApp('/docs')
    const snow = await screen.findByTestId('snowfall')
    expect(snow).not.toHaveAttribute('data-still')
    expect(snow.closest('[aria-hidden="true"]')).toHaveClass('pointer-events-none')
    expect(screen.getByTestId('string-lights')).toHaveAttribute('aria-hidden', 'true')
    expect(await screen.findByTestId('rail-mascot-hat')).toBeInTheDocument()
    await waitFor(() => expect(root).toHaveAttribute('data-seasonal', 'auto'))
    expect(root).toHaveAttribute('data-season', 'winter')
  })

  it('S2: in February there is snow but no lights; in July nothing at all', async () => {
    at(new Date(2027, 1, 10, 10))
    renderApp('/docs')
    await screen.findByTestId('snowfall')
    expect(screen.queryByTestId('string-lights')).not.toBeInTheDocument()
    cleanup()
    at(new Date(2027, 6, 10, 10))
    renderApp('/docs')
    await screen.findByTestId('rail-mascot')
    expect(screen.queryByTestId('snowfall')).not.toBeInTheDocument()
    expect(screen.queryByTestId('rail-mascot-hat')).not.toBeInTheDocument()
    expect(root).not.toHaveAttribute('data-season')
    expect(root).not.toHaveAttribute('data-seasonal')
  })

  it('S5: Still draws the snow without moving it, and so does less motion', async () => {
    at(new Date(2026, 11, 15, 10))
    writeSeasonal('still')
    renderApp('/docs')
    expect(await screen.findByTestId('snowfall')).toHaveAttribute('data-still')
    // The page's attribute is set from an effect, which can land after the snow is drawn.
    await waitFor(() => expect(root).toHaveAttribute('data-seasonal', 'still'))
    cleanup()
    writeSeasonal('auto')
    lessMotion()
    renderApp('/docs')
    expect(await screen.findByTestId('snowfall')).toHaveAttribute('data-still')
  })

  it('S1: Off, or Pepper switched off, leaves the app as it was', async () => {
    at(new Date(2026, 11, 15, 10))
    writeSeasonal('off')
    renderApp('/docs')
    await screen.findByTestId('app-rail')
    expect(screen.queryByTestId('snowfall')).not.toBeInTheDocument()
    expect(screen.queryByTestId('string-lights')).not.toBeInTheDocument()
    expect(root).not.toHaveAttribute('data-seasonal')
    cleanup()
    writeSeasonal('auto')
    localStorage.setItem(DELIGHT_KEY, 'off')
    reloadDelight()
    renderApp('/docs')
    await screen.findByTestId('app-rail')
    expect(screen.queryByTestId('snowfall')).not.toBeInTheDocument()
  })

  it('S1: Settings → Appearance picks Auto, Still or Off, and is greyed out with Pepper off', async () => {
    at(new Date(2026, 11, 15, 10))
    const user = userEvent.setup()
    renderApp('/settings/appearance')
    const group = await screen.findByTestId('seasonal-choice')
    expect(within(group).getByTestId('seasonal-auto')).toBeChecked()
    await user.click(within(group).getByText('Still'))
    expect(readSeasonal()).toBe('still')
    await waitFor(() => expect(screen.getByTestId('snowfall')).toHaveAttribute('data-still'))
    await user.click(within(group).getByText('Off'))
    await waitFor(() => expect(screen.queryByTestId('snowfall')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('delight-switch'))
    expect(group).toBeDisabled()
  })

  it('S1: the command menu turns the seasons off and on', async () => {
    at(new Date(2026, 11, 15, 10))
    const user = userEvent.setup()
    renderApp('/docs')
    await screen.findByTestId('snowfall')
    await user.keyboard('{Meta>}k{/Meta}')
    const menu = await screen.findByTestId('cmdk')
    await user.type(within(menu).getByRole('combobox'), 'seasonal')
    await user.click(await within(menu).findByText('Turn off seasonal touches'))
    expect(readSeasonal()).toBe('off')
    await waitFor(() => expect(screen.queryByTestId('snowfall')).not.toBeInTheDocument())
    await waitFor(async () => expect((await api.me()).settings.seasonal).toBe('off'))
    cleanup()
    localStorage.clear()
    renderApp('/settings/appearance')
    await waitFor(() => expect(screen.getByTestId('seasonal-off')).toBeChecked())
    expect(screen.queryByTestId('snowfall')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('seasonal-auto'))
    await waitFor(async () => expect((await api.me()).settings.seasonal).toBe('auto'))
  })

  it('S6: snow rests while a meeting is recording', async () => {
    at(new Date(2026, 11, 15, 10))
    renderApp('/docs')
    expect(await screen.findByTestId('snowfall')).not.toHaveAttribute('data-paused')
    act(() =>
      setLive({
        id: 'm1',
        title: 'Weekly sync',
        startedAt: new Date().toISOString(),
        state: 'recording',
        link: 'none',
        capturing: true,
        lostTrack: null,
        error: null,
      } as never),
    )
    await waitFor(() => expect(screen.getByTestId('snowfall')).toHaveAttribute('data-paused'))
  })

  it('S3, S7: Ask boxes take settled snow and frost', async () => {
    at(new Date(2026, 11, 15, 10))
    renderApp('/meetings/ask')
    const input = await screen.findByPlaceholderText('Ask across your meetings')
    const box = input.closest('[data-frost]')
    expect(box).toHaveAttribute('data-snow-ledge')
  })

  it('S9: tells the Mac app when the Dock icon should wear its snow cap', async () => {
    const posted: unknown[] = []
    const w = window as { webkit?: unknown }
    w.webkit = {
      messageHandlers: { hotsauceSeason: { postMessage: (b: unknown) => posted.push(b) } },
    }
    try {
      at(new Date(2026, 11, 15, 10))
      renderApp('/docs')
      await waitFor(() => expect(posted).toContainEqual({ winter: true }))
      act(() => writeSeasonal('off'))
      await waitFor(() => expect(posted.at(-1)).toEqual({ winter: false }))
      cleanup()
      posted.length = 0
      writeSeasonal('auto')
      at(new Date(2026, 6, 15, 10))
      renderApp('/docs')
      await waitFor(() => expect(posted).toContainEqual({ winter: false }))
      expect(posted).not.toContainEqual({ winter: true })
    } finally {
      delete w.webkit
    }
  })
})
