// S10 to S14 (docs/PLAN-seasonal-touches.md): the snow, drawn with three.js. Flakes fall in three
// depths and most pass behind the panels (S14); the nearer ones land on the panels' rounded tops,
// where snowPhysics piles them up, slides them down the corners and breaks clumps off the ends.
// Clumps fall, burst into powder and add to whatever panel they hit. Loaded on its own, only
// while it snows; Snowfall falls back to the flat snow when this can't start.

import { useEffect, useRef } from 'react'
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  Points,
  PointsMaterial,
  Scene,
  WebGLRenderer,
} from 'three'
import { showingDark, THEME_CHOSEN } from '../../lib/theme'
import { softwareGraphics } from './gpu'
import { flakeBudget } from './snowDrift'
import { followScroll, IDLE_MS, LEDGES, uncovered } from './snowLedges'
import { snowMemory } from './snowMemory'
import {
  brushOff,
  deposit,
  freshPile,
  landingAmount,
  type Pile,
  relax,
  resized,
  STEP,
  settledPile,
  surface,
} from './snowPhysics'

/** S17: each panel's snow, kept for the visit so it's still there after switching apps. */
const piles = snowMemory<Pile>()

interface Props {
  still: boolean
  heavy: boolean
  paused: boolean
  /** Called once if 3D can't start here, so the flat snow takes over. */
  onFail: () => void
}

const FRAME_S = 1 / 30
const GRAVITY = 900
/** S14: most flakes pass behind the panels; this share stays in front. */
const IN_FRONT = 0.12
/** Of the flakes crossing a panel's top, the share that lands on it. */
const LAND_CHANCE = 0.4
/** The nearer two layers' share of flakes, and their mean speed in pixels a second. */
const LANDING_SHARE = 0.65
const MEAN_SPEED = 54
const LAYERS = [
  { share: 0.35, size: 1.4, speed: [26, 36], lands: false },
  { share: 0.4, size: 2.1, speed: [40, 55], lands: true },
  { share: 0.25, size: 2.9, speed: [55, 72], lands: true },
] as const
/** Snow colours for each look. On a light page white snow sits on cream and vanishes, so the
 * light look gives flakes a slate tint and drifts a deeper shade, a firm outline and a darker
 * shadow. */
interface Palette {
  snow: readonly number[]
  shade: readonly number[]
  rim: readonly number[]
  rimAlpha: number
  shadow: number
  flake: readonly number[]
  flakeOpacity: number
  /** Light flakes are a little bigger: a pale dot on paper reads smaller than a white one on ink. */
  flakeScale: number
}
const DARK_LOOK: Palette = {
  snow: [0.965, 0.978, 1],
  shade: [0.76, 0.82, 0.9],
  rim: [0.55, 0.63, 0.76],
  rimAlpha: 0.55,
  shadow: 0.28,
  flake: [1, 1, 1],
  flakeOpacity: 0.9,
  flakeScale: 1,
}
const LIGHT_LOOK: Palette = {
  snow: [1, 1, 1],
  shade: [0.74, 0.8, 0.9],
  rim: [0.4, 0.48, 0.62],
  rimAlpha: 0.95,
  shadow: 0.42,
  flake: [0.42, 0.5, 0.64],
  flakeOpacity: 1,
  flakeScale: 1.3,
}
const BLACK = [0, 0, 0] as const
/** Seconds a drift keeps being redrawn after snow last landed, slid or was pushed on it. */
const SETTLE_S = 3

interface Flake {
  x: number
  y: number
  v: number
  ph: number
  amp: number
  front: boolean
}
interface Ledge {
  el: Element
  x: number
  top: number
  bottom: number
  pile: Pile
}
interface Lump {
  x: number
  y: number
  vx: number
  vy: number
  mass: number
  parts: [number, number][]
}
interface Puff {
  x: number
  y: number
  vx: number
  vy: number
  life: number
}

function radiusOf(el: Element, r: DOMRect): number {
  const css = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0
  return Math.min(css, r.height / 2, r.width / 2)
}

function softDot(): CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 32
  const g = c.getContext('2d')
  if (g) {
    const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16)
    // White with a cool edge, so a flake shows on the light theme's paper as well as the dark.
    gr.addColorStop(0, 'rgba(255,255,255,1)')
    gr.addColorStop(0.45, 'rgba(250,252,255,0.95)')
    gr.addColorStop(0.7, 'rgba(120,140,170,0.55)')
    gr.addColorStop(1, 'rgba(120,140,170,0)')
    g.fillStyle = gr
    g.fillRect(0, 0, 32, 32)
  }
  return new CanvasTexture(c)
}

function lump(x: number, y: number, vx: number, vy: number, mass: number): Lump {
  const n = Math.min(6, 2 + Math.ceil(mass / 3))
  return {
    x,
    y,
    vx,
    vy,
    mass,
    parts: Array.from({ length: n }, () => [Math.random() * 6 - 3, Math.random() * 5 - 2.5]),
  }
}

export default function Snow3D({ still, heavy, paused, onFail }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const props = useRef({ still, heavy, paused })
  const update = useRef<() => void>(() => {})
  const fail = useRef(onFail)
  fail.current = onFail

  useEffect(() => {
    props.current = { still, heavy, paused }
    update.current()
  }, [still, heavy, paused])

  useEffect(() => {
    // S5: Still always shows full drifts, also when the snow starts out on Still.
    if (props.current.still) piles.clear()
    const host = ref.current
    if (!host) return
    // Each mount owns its canvas, so letting go of its 3D context never hands a dead one to the
    // next mount (StrictMode mounts twice on the same element).
    const canvas = document.createElement('canvas')
    canvas.dataset.testid = 'snowfall'
    canvas.dataset.snow = '3d'
    canvas.className = 'h-full w-full'
    const mark = () => {
      canvas.toggleAttribute('data-still', props.current.still)
      canvas.toggleAttribute('data-paused', props.current.paused)
    }
    mark()
    host.appendChild(canvas)
    let renderer: WebGLRenderer
    try {
      renderer = new WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: 'low-power',
      })
    } catch {
      canvas.remove()
      fail.current()
      return
    }
    // S10: a computer drawing 3D without a graphics chip (software rendering) would spend its
    // processor on snow; it gets the flat snow instead.
    if (softwareGraphics(renderer.getContext())) {
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
      fail.current()
      return
    }
    renderer.setClearColor(0x000000, 0)
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    renderer.setPixelRatio(ratio)
    const scene = new Scene()
    const camera = new OrthographicCamera(0, 1, 0, 1, -10, 10)
    const dot = softDot()
    const disposables: { dispose: () => void }[] = [dot]

    let look: Palette = showingDark() ? DARK_LOOK : LIGHT_LOOK
    const flakeMats: { mat: PointsMaterial; opacity: number; size: number }[] = []
    const points = (max: number, size: number, opacity = 0.9) => {
      const pos = new Float32Array(max * 3)
      const geo = new BufferGeometry()
      geo.setAttribute('position', new BufferAttribute(pos, 3))
      const mat = new PointsMaterial({
        size: size * ratio,
        map: dot,
        transparent: true,
        depthWrite: false,
        sizeAttenuation: false,
        opacity,
      })
      scene.add(new Points(geo, mat))
      disposables.push(geo, mat)
      flakeMats.push({ mat, opacity, size: size * ratio })
      return { pos, geo, max }
    }
    const layers = LAYERS.map((l) => ({ ...l, ...points(400, l.size), flakes: [] as Flake[] }))
    const lumpDots = points(600, 6, 1)
    const puffDots = points(400, 2.4, 0.8)
    // The look can change while it snows (Settings, the device's dark mode, Follow the sun).
    const applyLook = () => {
      look = showingDark() ? DARK_LOOK : LIGHT_LOOK
      const [r = 1, g = 1, b = 1] = look.flake
      for (const { mat, opacity, size } of flakeMats) {
        mat.color.setRGB(r, g, b)
        mat.size = size * look.flakeScale
        mat.opacity = Math.min(1, opacity * (look.flakeOpacity / 0.9))
      }
      dirty = true
    }

    let snowPos = new Float32Array(0)
    let snowCol = new Float32Array(0)
    const snowGeo = new BufferGeometry()
    const snowMat = new MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      side: DoubleSide,
      depthWrite: false,
    })
    scene.add(new Mesh(snowGeo, snowMat))
    disposables.push(snowGeo, snowMat)

    let radii = new WeakMap<Element, number>()
    let dirty = true
    let settle = SETTLE_S
    let elements: Element[] = []
    let ledges: Ledge[] = []
    const lumps: Lump[] = []
    const puffs: Puff[] = []
    let W = 0
    let H = 0
    let amount = 0
    let frame = 0
    let pending = 0
    let last = 0
    let lastInput = performance.now()
    let broken = false
    let pointer: { x: number; t: number } | null = null
    let scrolled = false

    const moving = () => {
      const p = props.current
      return (
        !broken &&
        !document.hidden &&
        !p.still &&
        !p.paused &&
        performance.now() - lastInput < IDLE_MS
      )
    }

    const newFlake = (speed: readonly number[], anywhere: boolean): Flake => ({
      x: Math.random() * W,
      y: anywhere ? Math.random() * H : -6 - Math.random() * 30,
      v: (speed[0] ?? 30) + Math.random() * ((speed[1] ?? 40) - (speed[0] ?? 30)),
      ph: Math.random() * 6.3,
      amp: 6 + Math.random() * 14,
      front: Math.random() < IN_FRONT,
    })

    const size = () => {
      W = window.innerWidth
      H = window.innerHeight
      renderer.setSize(W, H, false)
      camera.right = W
      camera.bottom = H
      camera.updateProjectionMatrix()
      const budget = props.current.still ? 0 : flakeBudget(W, H, props.current.heavy) * 2
      for (const l of layers) {
        const want = Math.min(l.max, Math.round(budget * l.share))
        while (l.flakes.length < want) l.flakes.push(newFlake(l.speed, true))
        l.flakes.length = want
      }
      // S11: sized so a panel fills in about ten minutes of normal snow. A snow day (S4) has twice
      // the flakes, so it fills twice as fast. Flux: landing flakes per pixel of width per second.
      const crossing =
        (flakeBudget(W, H, false) * 2 * LANDING_SHARE * MEAN_SPEED) / Math.max(1, W * H)
      amount = landingAmount(crossing * LAND_CHANCE)
    }

    const findLedges = () => {
      elements = Array.from(document.querySelectorAll(LEDGES)).filter(uncovered)
      // Corner radii are read here, not every frame.
      radii = new WeakMap()
      dirty = true
    }

    const measure = () => {
      const before = ledges
      ledges = []
      for (const el of elements) {
        if (!el.isConnected) continue
        const r = el.getBoundingClientRect()
        if (r.width < 40 || r.height < 16 || r.top < 8 || r.top > H) continue
        let radius = radii.get(el)
        if (radius === undefined) {
          radius = radiusOf(el, r)
          radii.set(el, radius)
        }
        let pile = piles.get(el)
        const n = Math.max(2, Math.round(r.width / STEP) + 1)
        if (!pile)
          pile =
            props.current.still || !moving()
              ? settledPile(r.width, radius)
              : freshPile(r.width, radius)
        else if (pile.h.length !== n) pile = resized(pile, r.width, radius)
        piles.set(el, pile)
        const old = ledges.length < before.length ? before[ledges.length] : undefined
        if (!old || old.el !== el || old.x !== r.left || old.top !== r.top || old.pile !== pile)
          dirty = true
        ledges.push({ el, x: r.left, top: r.top, bottom: r.bottom, pile })
      }
      if (ledges.length !== before.length) dirty = true
    }

    const over = (L: Ledge, x: number) => x >= L.x && x <= L.x + (L.pile.h.length - 1) * STEP
    const column = (L: Ledge, x: number) =>
      Math.max(0, Math.min(L.pile.h.length - 1, Math.round((x - L.x) / STEP)))
    const surfaceY = (L: Ledge, x: number) => L.top + surface(L.pile, column(L, x))

    const step = (dt: number) => {
      for (const l of layers) {
        for (const f of l.flakes) {
          const before = f.y
          f.y += f.v * dt
          f.ph += dt * 1.3
          f.x += Math.cos(f.ph) * f.amp * dt
          let landed = false
          if (l.lands) {
            for (const L of ledges) {
              if (!over(L, f.x)) continue
              const s = surfaceY(L, f.x)
              if (before < s && f.y >= s && Math.random() < LAND_CHANCE) {
                deposit(L.pile, (f.x - L.x) / STEP, amount)
                settle = SETTLE_S
                landed = true
                break
              }
            }
          }
          if (landed || f.y > H + 10 || f.x < -20 || f.x > W + 20)
            Object.assign(f, newFlake(l.speed, false))
        }
      }
      // Snow keeps sliding for a while after it last changed; redraw the drifts until it rests.
      if (settle > 0) {
        settle -= dt
        dirty = true
      }
      for (const L of ledges) {
        for (const c of relax(L.pile)) {
          settle = SETTLE_S
          const end = c.side < 0 ? 0 : L.pile.h.length - 1
          lumps.push(
            lump(
              L.x + end * STEP + c.side * 3,
              L.top + surface(L.pile, end),
              c.side * (12 + Math.random() * 30),
              0,
              c.mass,
            ),
          )
        }
      }
      for (let k = lumps.length - 1; k >= 0; k--) {
        const c = lumps[k]
        if (!c) continue
        const before = c.y
        c.vy += GRAVITY * dt
        c.x += c.vx * dt
        c.y += c.vy * dt
        let hit = false
        for (const L of ledges) {
          if (!over(L, c.x)) continue
          const s = surfaceY(L, c.x)
          if (before < s - 1 && c.y >= s) {
            deposit(L.pile, (c.x - L.x) / STEP, c.mass * 0.18, 5)
            settle = SETTLE_S
            hit = true
            break
          }
        }
        if (hit)
          for (let p = 0; p < 8; p++)
            puffs.push({
              x: c.x,
              y: c.y - 2,
              vx: (Math.random() - 0.5) * 80,
              vy: -40 - Math.random() * 60,
              life: 0.5,
            })
        if (hit || c.y > H + 20) lumps.splice(k, 1)
      }
      for (let k = puffs.length - 1; k >= 0; k--) {
        const p = puffs[k]
        if (!p) continue
        p.vy += 300 * dt
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.life -= dt
        if (p.life <= 0) puffs.splice(k, 1)
      }
    }

    // The snow on every panel as one mesh: a soft shadow, the drift shaded toward its foot, a cool
    // rim on top, and a rounded lip leaning out over each end.
    const drawSnow = () => {
      // Only when a drift changed: most frames nothing on the panels moved.
      if (!dirty) return
      dirty = false
      // Vertices: three bands of 6 per column gap, and two lips of 8 triangles.
      let need = 0
      for (const L of ledges) need += (L.pile.h.length - 1) * 18 + 48
      if (snowPos.length < need * 3) {
        snowGeo.dispose()
        snowPos = new Float32Array(Math.ceil(need * 1.5) * 3)
        snowCol = new Float32Array(Math.ceil(need * 1.5) * 4)
        snowGeo.setAttribute('position', new BufferAttribute(snowPos, 3))
        snowGeo.setAttribute('color', new BufferAttribute(snowCol, 4))
      }
      let v = 0
      const put = (x: number, y: number, c: readonly number[], a: number) => {
        snowPos[v * 3] = x
        snowPos[v * 3 + 1] = y
        snowPos[v * 3 + 2] = 0
        snowCol[v * 4] = c[0] ?? 1
        snowCol[v * 4 + 1] = c[1] ?? 1
        snowCol[v * 4 + 2] = c[2] ?? 1
        snowCol[v * 4 + 3] = a
        v++
      }
      const band = (
        x0: number,
        x1: number,
        top0: number,
        top1: number,
        foot0: number,
        foot1: number,
        cTop: readonly number[],
        aTop: number,
        cFoot: readonly number[],
        aFoot: number,
      ) => {
        put(x0, top0, cTop, aTop)
        put(x1, top1, cTop, aTop)
        put(x0, foot0, cFoot, aFoot)
        put(x1, top1, cTop, aTop)
        put(x1, foot1, cFoot, aFoot)
        put(x0, foot0, cFoot, aFoot)
      }
      for (const L of ledges) {
        const { h, base } = L.pile
        const n = h.length
        for (let i = 0; i < n - 1; i++) {
          const h0 = h[i] ?? 0
          const h1 = h[i + 1] ?? 0
          if (h0 < 0.3 && h1 < 0.3) continue
          const x0 = L.x + i * STEP
          const x1 = x0 + STEP
          const s0 = L.top + surface(L.pile, i)
          const s1 = L.top + surface(L.pile, i + 1)
          const b0 = L.top + (base[i] ?? 0) + 1.5
          const b1 = L.top + (base[i + 1] ?? 0) + 1.5
          // A first dusting fades in rather than showing as a hard line.
          const a = Math.min(1, (h0 + h1) / 6)
          const body = Math.min(1, (h0 + h1) / 3)
          band(x0, x1, b0, b1, b0 + 5, b1 + 5, BLACK, look.shadow * a, BLACK, 0)
          band(x0, x1, s0, s1, b0, b1, look.snow, body, look.shade, body)
          band(
            x0,
            x1,
            s0 - 0.5,
            s1 - 0.5,
            s0 + 0.9,
            s1 + 0.9,
            look.rim,
            look.rimAlpha * a,
            look.snow,
            0,
          )
        }
        for (let e = 0; e < 2; e++) {
          const end = e === 0 ? 0 : n - 1
          const side = e === 0 ? -1 : 1
          const depth = h[end] ?? 0
          if (depth < 0.8) continue
          const cx = L.x + end * STEP
          const top = L.top + surface(L.pile, end)
          const foot = L.top + (base[end] ?? 0) + 1.5
          const cy = (top + foot) / 2
          const ry = (foot - top) / 2 + 0.4
          const rx = Math.min(8, depth * 0.9) + 1
          for (let k = 0; k < 8; k++) {
            const a0 = Math.PI / 2 + (k * Math.PI) / 8
            const a1 = a0 + Math.PI / 8
            put(cx, cy, look.snow, 1)
            put(
              cx + side * rx * Math.abs(Math.cos(a0)),
              cy - ry * Math.sin(a0),
              k < 4 ? look.snow : look.shade,
              1,
            )
            put(
              cx + side * rx * Math.abs(Math.cos(a1)),
              cy - ry * Math.sin(a1),
              k < 3 ? look.snow : look.shade,
              1,
            )
          }
        }
      }
      snowGeo.setDrawRange(0, v)
      const pos = snowGeo.getAttribute('position')
      const col = snowGeo.getAttribute('color')
      // Send only the part in use, not the whole buffer.
      if (pos instanceof BufferAttribute) {
        pos.clearUpdateRanges()
        pos.addUpdateRange(0, v * 3)
        pos.needsUpdate = true
      }
      if (col instanceof BufferAttribute) {
        col.clearUpdateRanges()
        col.addUpdateRange(0, v * 4)
        col.needsUpdate = true
      }
    }

    const draw = () => {
      const falling = moving()
      // S14: flakes over a panel are behind it, except the few in front and those about to land.
      const behind = (f: Flake) =>
        !f.front &&
        ledges.some(
          (L) =>
            f.x > L.x &&
            f.x < L.x + (L.pile.h.length - 1) * STEP &&
            f.y > L.top + 3 &&
            f.y < L.bottom,
        )
      for (const l of layers) {
        let k = 0
        if (falling)
          for (const f of l.flakes) {
            if (behind(f)) continue
            l.pos[k * 3] = f.x
            l.pos[k * 3 + 1] = f.y
            l.pos[k * 3 + 2] = 0
            k++
          }
        l.geo.setDrawRange(0, k)
        const pos = l.geo.getAttribute('position')
        if (pos) pos.needsUpdate = true
      }
      let k = 0
      for (const c of lumps)
        for (const [ox, oy] of c.parts) {
          if (k >= lumpDots.max) break
          lumpDots.pos[k * 3] = c.x + ox
          lumpDots.pos[k * 3 + 1] = c.y + oy
          k++
        }
      lumpDots.geo.setDrawRange(0, k)
      lumpDots.geo.getAttribute('position').needsUpdate = true
      k = 0
      for (const p of puffs) {
        if (k >= puffDots.max) break
        puffDots.pos[k * 3] = p.x
        puffDots.pos[k * 3 + 1] = p.y
        k++
      }
      puffDots.geo.setDrawRange(0, k)
      puffDots.geo.getAttribute('position').needsUpdate = true
      drawSnow()
      renderer.render(scene, camera)
    }

    const redraw = () => {
      if (pending || frame) return
      pending = requestAnimationFrame(() => {
        pending = 0
        scrolled = false
        try {
          measure()
          draw()
        } catch {
          stop()
        }
      })
    }

    const tick = (t: number) => {
      frame = 0
      if (!moving()) {
        lumps.length = 0
        puffs.length = 0
        // Coming to rest mid-scroll: draw the drifts where the panels are now, not a frame late.
        if (scrolled) {
          scrolled = false
          try {
            measure()
            draw()
          } catch {
            stop()
          }
        } else redraw()
        return
      }
      frame = requestAnimationFrame(tick)
      const dt = (t - last) / 1000
      if (dt < FRAME_S) {
        // Between snow steps the flakes hold still, but the drifts follow the page every frame.
        if (scrolled) {
          scrolled = false
          try {
            measure()
            draw()
          } catch {
            stop()
          }
        }
        return
      }
      last = t
      scrolled = false
      try {
        measure()
        step(Math.min(dt, 2 * FRAME_S))
        draw()
      } catch {
        // A decoration never breaks the page: fall back to the flat snow rather than freeze.
        stop()
      }
    }
    const start = () => {
      if (!frame && moving()) {
        last = performance.now()
        frame = requestAnimationFrame(tick)
      }
    }

    const input = (e: Event) => {
      lastInput = performance.now()
      // S13: the pointer pushes snow off a panel's top, and it falls.
      if (e.type === 'pointermove' && moving()) {
        const { clientX: x, clientY: y } = e as PointerEvent
        const now = performance.now()
        const vx = pointer && now - pointer.t < 100 ? (x - pointer.x) * 30 : 0
        pointer = { x, t: now }
        for (const L of ledges) {
          if (!over(L, x)) continue
          const c = column(L, x)
          const s = L.top + surface(L.pile, c)
          if (y < s - 10 || y > L.top + (L.pile.base[c] ?? 0) + 8) continue
          const mass = brushOff(L.pile, c)
          settle = SETTLE_S
          if (mass > 1) lumps.push(lump(x, s - 2, vx * 0.4, -80, mass))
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
    const lost = (e: Event) => {
      e.preventDefault()
      stop()
    }

    const restyle = () => {
      applyLook()
      redraw()
    }
    let scheme: MediaQueryList | null = null
    try {
      scheme = window.matchMedia('(prefers-color-scheme: dark)')
    } catch {
      scheme = null
    }
    const looks = new MutationObserver(restyle)

    update.current = () => {
      // S5: Still always shows full drifts.
      if (props.current.still) piles.clear()
      dirty = true
      mark()
      size()
      redraw()
      start()
    }
    let cleaned = false
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      update.current = () => {}
      cancelAnimationFrame(frame)
      cancelAnimationFrame(pending)
      unfollow()
      window.clearInterval(refind)
      window.removeEventListener('resize', resize)
      window.removeEventListener(THEME_CHOSEN, restyle)
      scheme?.removeEventListener('change', restyle)
      looks.disconnect()
      for (const type of ['pointermove', 'keydown', 'wheel', 'touchstart'])
        window.removeEventListener(type, input)
      document.removeEventListener('visibilitychange', visible)
      canvas.removeEventListener('webglcontextlost', lost)
      for (const d of disposables) d.dispose()
      renderer.dispose()
      // dispose() keeps the 3D context; browsers allow only a few at once, so let it go.
      renderer.forceContextLoss()
      canvas.remove()
    }
    // Any error after start: let go of everything and switch to the flat snow.
    function stop() {
      broken = true
      cleanup()
      fail.current()
    }
    let refind = 0
    let unfollow = () => {}
    try {
      applyLook()
      size()
      findLedges()
      measure()
      draw()
    } catch {
      stop()
      return
    }
    start()
    refind = window.setInterval(() => {
      if (!moving()) return
      findLedges()
      redraw()
    }, 1000)
    window.addEventListener('resize', resize)
    window.addEventListener(THEME_CHOSEN, restyle)
    scheme?.addEventListener('change', restyle)
    looks.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-scheme'],
    })
    unfollow = followScroll(onScroll, () => {
      findLedges()
      redraw()
    })
    for (const type of ['pointermove', 'keydown', 'wheel', 'touchstart'])
      window.addEventListener(type, input, { passive: true })
    document.addEventListener('visibilitychange', visible)
    canvas.addEventListener('webglcontextlost', lost)
    return cleanup
  }, [])

  return <div ref={ref} aria-hidden="true" className="pointer-events-none fixed inset-0 z-[35]" />
}
