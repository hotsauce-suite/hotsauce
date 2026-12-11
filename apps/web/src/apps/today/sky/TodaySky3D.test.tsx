// R10, R13, R15, R16 (docs/PLAN-today-sky.md): how Today's sky hands over to the 3D sky and back.
// jsdom draws no 3D, so the three.js part is replaced by a stand-in that reports what it was given.

import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SEASONAL_KEY } from '../../../lib/seasons'
import { type LiveSnapshot, setLive } from '../../meetings/live/liveState'
import type { Sky3DProps } from './Sky3D'
import { publishSkyWeather, publishSkyWind, SKY_SCENE_KEY } from './skyState'
import { SkyBand, TodaySky } from './TodaySky'

const seen: { props: Sky3DProps | null } = { props: null }

vi.mock('./Sky3D', () => ({
  default: (props: Sky3DProps) => {
    seen.props = props
    return <div data-testid="today-sky-3d" />
  },
}))

const MONTPELIER = { lat: 44.26, lon: -72.58 }
const DAY = new Date('2026-11-19T16:40:00Z')

function band(symbol: string | null = 'partlycloudy_day') {
  return render(
    <MemoryRouter>
      <SkyBand scene="sky" now={DAY} place={MONTPELIER} symbol={symbol}>
        <p>Good afternoon</p>
      </SkyBand>
    </MemoryRouter>,
  )
}

const w = window as { WebGLRenderingContext?: unknown }

beforeEach(() => {
  seen.props = null
  w.WebGLRenderingContext = function WebGLRenderingContext() {}
  // A graphics chip, as the 3D sky's probe sees it.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    RENDERER: 1,
    getExtension: () => null,
    getParameter: () => 'ANGLE (Apple, Apple M2, OpenGL 4.1)',
  } as unknown as RenderingContext)
})

afterEach(() => {
  vi.restoreAllMocks()
  delete w.WebGLRenderingContext
  localStorage.removeItem(SEASONAL_KEY)
  localStorage.removeItem(SKY_SCENE_KEY)
  publishSkyWind(null)
  publishSkyWeather(null)
  setLive(null)
})

describe('the sky in 3D', () => {
  it('R10: a computer drawing 3D in software keeps the flat sky and never loads the 3D one', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      RENDERER: 1,
      getExtension: () => null,
      getParameter: () => 'Google SwiftShader',
    } as unknown as RenderingContext)
    band()
    expect(screen.getByTestId('today-sky')).toHaveAttribute('data-depth', 'flat')
    expect(screen.queryByTestId('today-sky-3d')).toBeNull()
  })

  it('R10: a browser without 3D keeps the flat sky and never loads the 3D one', () => {
    delete w.WebGLRenderingContext
    band()
    expect(screen.getByTestId('today-sky')).toHaveAttribute('data-depth', 'flat')
    expect(screen.queryByTestId('today-sky-3d')).toBeNull()
  })

  it('R10, R11: the 3D sky gets the real sun and weather, and replaces the flat one once drawn', async () => {
    const { container } = band()
    await screen.findByTestId('today-sky-3d')
    const props = seen.props
    if (!props) throw new Error('the 3D sky was not given anything')
    expect(props.phase).toBe('day')
    expect(props.sun).not.toBeNull()
    expect(props.moon).toBeNull()
    expect(props.weather.clouds).toBe(1)
    // Until it has drawn, the flat sky shows.
    expect(screen.getByTestId('today-sky')).toHaveAttribute('data-depth', 'flat')
    expect(container.querySelector('.sky-cloud')).not.toBeNull()
    act(() => props.onReady())
    expect(screen.getByTestId('today-sky')).toHaveAttribute('data-depth', '3d')
    expect(container.querySelector('.sky-cloud')).toBeNull()
    expect(screen.getByTestId('today-sun')).toHaveClass('invisible')
    // R16: the hover text and sun line work as before.
    expect(container.querySelector('[title^="Sunrise"]')).not.toBeNull()
    expect(screen.getByTestId('today-sun-line')).toHaveTextContent(/Sunrise .* · Sunset/)
  })

  it('R10: if the 3D sky can’t start, the flat sky stays', async () => {
    band()
    await screen.findByTestId('today-sky-3d')
    act(() => seen.props?.onFail())
    expect(screen.queryByTestId('today-sky-3d')).toBeNull()
    expect(screen.getByTestId('today-sky')).toHaveAttribute('data-depth', 'flat')
    expect(screen.getByTestId('today-sun')).not.toHaveClass('invisible')
  })

  it('R11: at night the moon goes to the 3D sky with its age', async () => {
    render(
      <MemoryRouter>
        <SkyBand
          scene="sky"
          now={new Date('2026-11-22T04:00:00Z')}
          place={MONTPELIER}
          symbol={null}
        >
          <p>Good evening</p>
        </SkyBand>
      </MemoryRouter>,
    )
    await screen.findByTestId('today-sky-3d')
    expect(seen.props?.sun).toBeNull()
    expect(seen.props?.moon?.age).toBeGreaterThan(0.25)
    expect(seen.props?.moon?.age).toBeLessThan(0.5)
  })

  it('R10: the Sun path look stays flat', () => {
    render(
      <MemoryRouter>
        <SkyBand scene="path" now={DAY} place={MONTPELIER} symbol={null}>
          <p>Hi</p>
        </SkyBand>
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('today-sky-3d')).toBeNull()
  })

  it('R13, R15: on Today it gets the wind, holds still when Small touches is Still, and rests while recording', async () => {
    publishSkyWind({ speed: 6, from: 270 })
    render(
      <MemoryRouter>
        <TodaySky now={DAY}>
          <p>Hi</p>
        </TodaySky>
      </MemoryRouter>,
    )
    await screen.findByTestId('today-sky-3d')
    expect(seen.props?.wind).toEqual({ speed: 6, from: 270 })
    expect(seen.props?.still).toBe(false)
    expect(seen.props?.paused).toBe(false)
    act(() => setLive({ id: 'm1' } as LiveSnapshot))
    await waitFor(() => expect(seen.props?.paused).toBe(true))
  })

  it('R15: Small touches set to Still holds the sky still', async () => {
    localStorage.setItem(SEASONAL_KEY, 'still')
    render(
      <MemoryRouter>
        <TodaySky now={DAY}>
          <p>Hi</p>
        </TodaySky>
      </MemoryRouter>,
    )
    await screen.findByTestId('today-sky-3d')
    expect(seen.props?.still).toBe(true)
  })
})
