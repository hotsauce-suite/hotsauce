// S3 to S6: snow over the whole window, settling on the tops of panels that opt in with
// `data-snow-ledge` (and Today's tiles). One canvas that never takes the pointer. On Still the
// drifts are drawn once, full, and redrawn only when something moves under them.
//
// `Snowfall` draws it in 3D (Snow3D, S10 to S14) where the browser can, loading three.js only
// then, and falls back to `FlatSnow`, the original flat drawing, where it can't.

import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { showingDark } from '../../lib/theme'
import { softwareGraphics } from './gpu'
import {
  brush,
  DRIFT_STEP,
  driftColumns,
  flakeBudget,
  fullDrift,
  resample,
  settle,
} from './snowDrift'
import { followScroll, IDLE_MS, LEDGES, uncovered } from './snowLedges'
import { snowMemory } from './snowMemory'

export { IDLE_MS, LEDGES } from './snowLedges'

// If the 3D code can't load (offline, say), fall back to the flat snow instead of failing.
function NoSnow3D({ onFail }: { onFail: () => void }) {
  useEffect(() => onFail(), [onFail])
  return <span hidden />
}
const Snow3D = lazy(() => import('./Snow3D').catch(() => ({ default: NoSnow3D })))

/** Whether this browser draws 3D at all; Snow3D still falls back if it can't start one. */
/** S10: whether this computer draws 3D on a graphics chip, asked with a throwaway context each
 * time the snow starts, before three.js is fetched: where 3D would be drawn in software the flat
 * snow is used and three.js is never downloaded. */
function can3d(): boolean {
  if (typeof window === 'undefined' || typeof window.WebGLRenderingContext === 'undefined')
    return false
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2') ?? probe.getContext('webgl')
    if (!gl) return false
    const soft = softwareGraphics(gl)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return !soft
  } catch {
    return false
  }
}

const FRAME_MS = 33

interface Flake {
  x: number
  y: number
  r: number
  v: number
  sway: number
}

interface Ledge {
  el: Element
  x: number
  top: number
  h: Float32Array
}

/** S17: each panel's drift, kept for the visit so it's still there after switching apps. */
const drifts = snowMemory<Float32Array>()

interface Props {
  still: boolean
  heavy: boolean
  paused: boolean
}

export function Snowfall(props: Props) {
  const [flat, setFlat] = useState(() => !can3d())
  if (flat) return <FlatSnow {...props} />
  return (
    <Suspense fallback={null}>
      <Snow3D {...props} onFail={() => setFlat(true)} />
    </Suspense>
  )
}

export function FlatSnow({ still, heavy, paused }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const props = useRef<Props>({ still, heavy, paused })
  const update = useRef<() => void>(() => {})

  useEffect(() => {
    props.current = { still, heavy, paused }
    update.current()
  }, [still, heavy, paused])

  useEffect(() => {
    // S5: Still always shows full drifts, also when the snow starts out on Still.
    if (props.current.still) drifts.clear()
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    // A decoration never breaks the page: no usable canvas, no snow.
    if (!canvas || !ctx || typeof ctx.setTransform !== 'function') return
    let elements: Element[] = []
    let ledges: Ledge[] = []
    const flakes: Flake[] = []
    let W = 0
    let H = 0
    let frame = 0
    let pending = 0
    let last = 0
    let lastInput = performance.now()
    let broken = false
    let scrolled = false

    const moving = () => {
      const p = props.current
      return !broken && !p.still && !p.paused && performance.now() - lastInput < IDLE_MS
    }

    const newFlake = (anywhere: boolean): Flake => ({
      x: Math.random() * W,
      y: anywhere ? Math.random() * H : -4,
      r: 0.8 + Math.random() * 1.7,
      v: 0.5 + Math.random() * 0.9,
      sway: Math.random() * 6.3,
    })

    const size = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      W = window.innerWidth
      H = window.innerHeight
      canvas.width = Math.round(W * ratio)
      canvas.height = Math.round(H * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      const want = props.current.still ? 0 : flakeBudget(W, H, props.current.heavy)
      while (flakes.length < want) flakes.push(newFlake(true))
      flakes.length = want
    }

    const findLedges = () => {
      elements = Array.from(document.querySelectorAll(LEDGES)).filter(uncovered)
    }

    // Where each panel's top is now; panels scroll and resize, so this runs every frame drawn.
    const measure = () => {
      ledges = []
      for (const el of elements) {
        if (!el.isConnected) continue
        const r = el.getBoundingClientRect()
        if (r.width < 40 || r.height < 16 || r.top < 8 || r.top > H) continue
        const n = driftColumns(r.width)
        let h = drifts.get(el)
        if (!h) h = fullDrift(n, props.current.still ? 1 : 0.35)
        else if (h.length !== n) h = resample(h, n)
        drifts.set(el, h)
        ledges.push({ el, x: r.left, top: r.top, h })
      }
    }

    const draw = () => {
      ctx.clearRect(0, 0, W, H)
      if (moving() && flakes.length) {
        ctx.beginPath()
        for (const f of flakes) {
          ctx.moveTo(f.x + f.r, f.y)
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
        }
        // On a light page white flakes vanish into the paper: they take a slate tint there.
        const light = !showingDark()
        ctx.fillStyle = light ? 'rgba(150, 168, 198, 0.95)' : 'rgba(255, 255, 255, 0.92)'
        ctx.fill()
        ctx.strokeStyle = light ? 'rgba(90, 108, 140, 0.6)' : 'rgba(110, 130, 160, 0.35)'
        ctx.lineWidth = 0.6
        ctx.stroke()
      }
      if (!ledges.length) return
      ctx.beginPath()
      for (const { x, top, h } of ledges) {
        ctx.moveTo(x, top)
        for (let i = 0; i < h.length; i++) ctx.lineTo(x + i * DRIFT_STEP, top - (h[i] ?? 0))
        ctx.lineTo(x + (h.length - 1) * DRIFT_STEP, top)
        ctx.closePath()
      }
      const light = !showingDark()
      ctx.fillStyle = light ? '#ffffff' : '#f7faff'
      ctx.fill()
      ctx.strokeStyle = light ? 'rgba(80, 98, 130, 0.8)' : 'rgba(110, 130, 160, 0.4)'
      ctx.lineWidth = light ? 1.1 : 0.8
      ctx.stroke()
    }

    const fall = (t: number) => {
      for (const f of flakes) {
        f.y += f.v * (1 + f.r * 0.25)
        f.x += Math.sin(t / 900 + f.sway) * 0.35
        let landed = false
        for (const L of ledges) {
          if (f.x < L.x || f.x >= L.x + L.h.length * DRIFT_STEP) continue
          const i = Math.floor((f.x - L.x) / DRIFT_STEP)
          const surface = L.top - (L.h[i] ?? 0)
          if (f.y >= surface && f.y < surface + 5) {
            settle(L.h, i, f.r * 0.3)
            landed = true
            break
          }
        }
        if (landed || f.y > H + 4) Object.assign(f, newFlake(false))
      }
    }

    // Still, paused or resting: one picture, redrawn when what is under it moves.
    const redraw = () => {
      if (pending || frame) return
      pending = requestAnimationFrame(() => {
        pending = 0
        scrolled = false
        measure()
        draw()
      })
    }

    const tick = (t: number) => {
      frame = 0
      if (!moving()) {
        // Coming to rest mid-scroll: draw the drifts where the panels are now, not a frame late.
        if (scrolled) {
          scrolled = false
          measure()
          draw()
        } else redraw()
        return
      }
      frame = requestAnimationFrame(tick)
      if (t - last < FRAME_MS) {
        // Between snow steps the flakes hold still, but the drifts follow the page every frame.
        if (scrolled) {
          scrolled = false
          try {
            measure()
            draw()
          } catch {
            broken = true
          }
        }
        return
      }
      last = t
      scrolled = false
      try {
        measure()
        fall(t)
        draw()
      } catch {
        // Something about this browser's canvas is off: stop the snow rather than the page.
        broken = true
      }
    }
    const start = () => {
      if (!frame && moving()) frame = requestAnimationFrame(tick)
    }

    const input = (e: Event) => {
      lastInput = performance.now()
      // S3: the pointer brushes snow off a panel's top. Nothing falls on Still to fill it again.
      if (e.type === 'pointermove' && moving()) {
        const { clientX: px, clientY: py } = e as PointerEvent
        for (const L of ledges) {
          if (Math.abs(py - L.top) > 24 || px < L.x - 10 || px > L.x + L.h.length * DRIFT_STEP + 10)
            continue
          brush(L.h, Math.floor((px - L.x) / DRIFT_STEP), 6)
        }
      }
      start()
    }

    // S16: a scroll moves the panels under the drifts, so the very next frame redraws them.
    const onScroll = () => {
      scrolled = true
      redraw()
    }
    const resize = () => {
      size()
      findLedges()
      redraw()
    }
    const visible = () => {
      if (!document.hidden) start()
    }

    update.current = () => {
      // S5: Still always shows full drifts.
      if (props.current.still) drifts.clear()
      size()
      redraw()
      start()
    }
    size()
    findLedges()
    measure()
    draw()
    start()
    const refind = window.setInterval(() => {
      findLedges()
      redraw()
    }, 1000)
    window.addEventListener('resize', resize)
    const unfollow = followScroll(onScroll, () => {
      findLedges()
      redraw()
    })
    for (const type of ['pointermove', 'keydown', 'wheel', 'touchstart'])
      window.addEventListener(type, input, { passive: true })
    document.addEventListener('visibilitychange', visible)
    return () => {
      update.current = () => {}
      cancelAnimationFrame(frame)
      cancelAnimationFrame(pending)
      unfollow()
      window.clearInterval(refind)
      window.removeEventListener('resize', resize)
      for (const type of ['pointermove', 'keydown', 'wheel', 'touchstart'])
        window.removeEventListener(type, input)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[35]">
      <canvas
        ref={ref}
        data-testid="snowfall"
        data-snow="flat"
        data-still={still ? '' : undefined}
        data-paused={paused ? '' : undefined}
        className="h-full w-full"
      />
    </div>
  )
}
