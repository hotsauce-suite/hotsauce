import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDLE_MS, Snowfall } from './Snowfall'
import { forgetAllSnow } from './snowMemory'

// docs/PLAN-seasonal-touches.md S3, S5, S6: the canvas itself, with a stand-in 2D context that
// counts what is drawn and a frame queue the test runs by hand.

let calls: Record<string, number>
/** Where each drift outline started: (x, y) of every moveTo. */
let moves: [number, number][]
let frames: Map<number, FrameRequestCallback>
let nextId: number
let now: number

function fakeContext() {
  const count =
    (name: string) =>
    (...args: number[]) => {
      calls[name] = (calls[name] ?? 0) + 1
      if (name === 'moveTo') moves.push([args[0] ?? 0, args[1] ?? 0])
    }
  return Object.fromEntries(
    [
      'setTransform',
      'clearRect',
      'beginPath',
      'moveTo',
      'arc',
      'lineTo',
      'closePath',
      'fill',
      'stroke',
    ].map((n) => [n, count(n)]),
  ) as unknown as CanvasRenderingContext2D
}

/** Runs the frames waiting now (not ones they ask for), `ms` apart. */
function runFrames(rounds: number, ms = 40) {
  for (let k = 0; k < rounds; k++) {
    now += ms
    const waiting = [...frames.entries()]
    frames.clear()
    act(() => {
      for (const [, cb] of waiting) cb(now)
    })
  }
}

let ledge: HTMLDivElement

beforeEach(() => {
  forgetAllSnow()
  calls = {}
  moves = []
  frames = new Map()
  nextId = 1
  now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(fakeContext as never)
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = nextId++
    frames.set(id, cb)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id)
  })
  // A panel for snow to settle on: 300 px wide, its top 200 px down.
  ledge = document.createElement('div')
  ledge.setAttribute('data-snow-ledge', '')
  ledge.getBoundingClientRect = () => new DOMRect(100, 200, 300, 80)
  document.body.appendChild(ledge)
})

afterEach(() => {
  ledge.remove()
  vi.restoreAllMocks()
})

describe('the snowfall canvas', () => {
  it('S3: on Auto flakes fall every frame and the panel gets a drift', () => {
    render(<Snowfall still={false} heavy={false} paused={false} />)
    expect(frames.size).toBe(1)
    runFrames(5)
    expect(calls.arc ?? 0).toBeGreaterThan(0)
    expect(calls.lineTo ?? 0).toBeGreaterThan(100)
    expect(frames.size).toBe(1)
  })

  it('S15: on a light page the flakes are tinted and the drift outlined, so they show on paper', () => {
    const contexts: Record<string, unknown>[] = []
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation((() => {
      const ctx = fakeContext() as unknown as Record<string, unknown>
      contexts.push(ctx)
      return ctx
    }) as never)
    const look = (theme: string) => {
      document.documentElement.setAttribute('data-theme', theme)
      const view = render(<Snowfall still={false} heavy={false} paused={false} />)
      runFrames(2)
      const ctx = contexts.at(-1) ?? {}
      view.unmount()
      return { fill: ctx.fillStyle, stroke: ctx.strokeStyle }
    }
    try {
      const light = look('light')
      const dark = look('dark')
      expect(light.fill).toBe('#ffffff')
      expect(light.stroke).toBe('rgba(80, 98, 130, 0.8)')
      expect(dark.fill).toBe('#f7faff')
      expect(dark.stroke).not.toBe(light.stroke)
    } finally {
      document.documentElement.removeAttribute('data-theme')
    }
  })

  it('S5: Still draws the drift once, no flakes and no frames after', () => {
    render(<Snowfall still heavy={false} paused={false} />)
    expect(calls.arc ?? 0).toBe(0)
    expect(calls.lineTo ?? 0).toBeGreaterThan(100)
    expect(frames.size).toBe(0)
    const drawn = calls.clearRect
    fireEvent.pointerMove(window, { clientX: 250, clientY: 199 })
    runFrames(3)
    expect(calls.clearRect).toBe(drawn)
  })

  it('S6: while a meeting records nothing is drawn each frame, even as the pointer moves', () => {
    render(<Snowfall still={false} heavy={false} paused />)
    expect(frames.size).toBe(0)
    const drawn = calls.clearRect
    for (let i = 0; i < 20; i++) fireEvent.pointerMove(window, { clientX: 10 * i, clientY: 199 })
    runFrames(3)
    expect(calls.clearRect).toBe(drawn)
  })

  it('S6: after two minutes with no input the snow rests, and the next input wakes it', () => {
    render(<Snowfall still={false} heavy={false} paused={false} />)
    runFrames(3)
    now += IDLE_MS
    runFrames(3)
    expect(frames.size).toBe(0)
    const arcs = calls.arc
    fireEvent.keyDown(window, { key: 'a' })
    expect(frames.size).toBe(1)
    runFrames(2)
    expect(calls.arc ?? 0).toBeGreaterThan(arcs ?? 0)
  })

  it('S6: a recording that starts later stops the frames without losing the drift', () => {
    const view = render(<Snowfall still={false} heavy={false} paused={false} />)
    runFrames(3)
    view.rerender(<Snowfall still={false} heavy={false} paused />)
    runFrames(3)
    expect(frames.size).toBe(0)
    view.rerender(<Snowfall still={false} heavy={false} paused={false} />)
    expect(frames.size).toBeGreaterThan(0)
  })

  /** Moves the panel to `top` and scrolls, as a page scroll does. */
  function scrollPanelTo(top: number) {
    ledge.getBoundingClientRect = () => new DOMRect(100, top, 300, 80)
    moves = []
    fireEvent.scroll(window)
  }
  /** Whether the last picture drew the panel's drift with its foot at `top`. */
  const driftAt = (top: number) => moves.some(([x, y]) => x === 100 && y === top)

  it('S16: on Still the drift follows a scroll on the very next frame, not after it ends', () => {
    render(<Snowfall still heavy={false} paused={false} />)
    expect(driftAt(200)).toBe(true)
    scrollPanelTo(150)
    runFrames(1, 16)
    expect(driftAt(150)).toBe(true)
    scrollPanelTo(120)
    runFrames(1, 16)
    expect(driftAt(120)).toBe(true)
  })

  it('S16: while it snows the drift follows a scroll every frame, also between snow steps', () => {
    render(<Snowfall still={false} heavy={false} paused={false} />)
    runFrames(3)
    const arcs = calls.arc ?? 0
    // 16 ms apart: faster than the snow steps (about 30 a second), as a 60 Hz screen draws.
    for (const top of [190, 180, 170]) {
      scrollPanelTo(top)
      runFrames(1, 16)
      expect(driftAt(top)).toBe(true)
    }
    expect(calls.arc ?? 0).toBeGreaterThan(arcs)
  })

  /** A stand-in 3D context that names its renderer, for the check before three.js loads. */
  function webgl(renderer: string) {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
    ) {
      if (type !== 'webgl2' && type !== 'webgl') return fakeContext()
      return {
        RENDERER: 1,
        getExtension: () => null,
        getParameter: () => renderer,
      }
    } as never)
  }

  it('S10: draws in 3D where the browser can, and falls back to the flat snow when 3D can not start', async () => {
    const w = window as { WebGLRenderingContext?: unknown }
    w.WebGLRenderingContext = class {}
    webgl('ANGLE (Apple, ANGLE Metal Renderer: Apple M2)')
    try {
      render(<Snowfall still={false} heavy={false} paused={false} />)
      // The stand-in has no real 3D, so three.js can't start and the flat snow takes over.
      await waitFor(
        () => expect(screen.getByTestId('snowfall')).toHaveAttribute('data-snow', 'flat'),
        { timeout: 5000 },
      )
    } finally {
      delete w.WebGLRenderingContext
    }
  })

  it('S10: a computer that draws 3D in software gets the flat snow straight away', () => {
    const w = window as { WebGLRenderingContext?: unknown }
    w.WebGLRenderingContext = class {}
    webgl('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)')
    try {
      render(<Snowfall still={false} heavy={false} paused={false} />)
      expect(screen.getByTestId('snowfall')).toHaveAttribute('data-snow', 'flat')
    } finally {
      delete w.WebGLRenderingContext
    }
  })

  it('S10: a browser without 3D gets the flat snow straight away', () => {
    render(<Snowfall still={false} heavy={false} paused={false} />)
    expect(screen.getByTestId('snowfall')).toHaveAttribute('data-snow', 'flat')
  })
})
