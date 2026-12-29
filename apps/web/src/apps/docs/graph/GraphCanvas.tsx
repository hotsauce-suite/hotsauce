// Draws the graph of pages (docs/PLAN-double-bracket-links.md, R23): dots that push each other
// apart and are held together by their links. Drag a dot, drag the space between them to move
// around, and scroll or pinch to zoom.

import type { GraphNode } from '@hotsauce/format'
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../../components/Icon'
import { itemKindLabel } from '../../../lib/fileLinks'
import { dotSize, GROUPS, type GraphView, groupOf, neighbours, nodeKey } from './graphView'

interface Dot extends SimulationNodeDatum {
  node: GraphNode
  size: number
}
type Line = SimulationLinkDatum<Dot>

/** Where the middle of the picture is, and how far in. */
interface Camera {
  x: number
  y: number
  zoom: number
}

const MIN_ZOOM = 0.08
const MAX_ZOOM = 6
/** A press that moves less than this is a click. */
const CLICK_SLOP = 5
/** How long a big graph may take to settle before it is first drawn. */
const SETTLE_MS = 250
const SLICE_MS = 12

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

export function GraphCanvas({
  view,
  around,
  onOpen,
}: {
  view: GraphView
  /** The page it is all about, ringed and always named. */
  around: string | null
  onOpen: (node: GraphNode) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const camera = useRef<Camera>({ x: 0, y: 0, zoom: 1 })
  /** Until the member moves or zooms, the whole graph is kept in view. */
  const moved = useRef(false)
  const places = useRef(new Map<string, { x: number; y: number }>())
  const sim = useRef<Simulation<Dot, Line> | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const overRef = useRef<number | null>(null)
  const near = useMemo(() => neighbours(view.nodes.length, view.lines), [view])
  const [colors, setColors] = useState<Colors | null>(null)

  useEffect(() => watchColors(setColors), [])

  const dots = useMemo(
    () => view.nodes.map((node): Dot => ({ node, size: dotSize(node.links) })),
    [view],
  )

  const draw = useCallback(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx || !colors) return
    const { clientWidth: width, clientHeight: height } = el
    const dpr = window.devicePixelRatio || 1
    if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
      el.width = Math.round(width * dpr)
      el.height = Math.round(height * dpr)
    }
    if (!moved.current) camera.current = fit(dots, width, height)
    paint(
      ctx,
      dpr,
      { width, height, dots, lines: view.lines, near, colors, around },
      camera.current,
      overRef.current,
    )
  }, [dots, view, near, colors, around])

  // One picture a frame, however many things ask for one.
  const frame = useRef(0)
  const drawRef = useRef(draw)
  drawRef.current = draw
  const redraw = useCallback(() => {
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      drawRef.current()
    })
  }, [])
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      frame.current = 0
    },
    [],
  )

  useEffect(() => {
    // A page already shown stays about where it was when the choices change.
    for (const dot of dots) {
      const at = places.current.get(nodeKey(dot.node))
      if (at) Object.assign(dot, at)
    }
    const known = dots.every((dot) => dot.x !== undefined)
    const lines: Line[] = view.lines.map(([source, target]) => ({ source, target }))
    const run = forceSimulation<Dot, Line>(dots)
      .force(
        'link',
        forceLink<Dot, Line>(lines).distance(
          (line) => 48 + (line.source as Dot).size + (line.target as Dot).size,
        ),
      )
      .force('push', forceManyBody<Dot>().strength(-130).distanceMax(700))
      .force(
        'apart',
        forceCollide<Dot>((dot) => dot.size + 5),
      )
      .force('x', forceX<Dot>(0).strength(0.06))
      .force('y', forceY<Dot>(0).strength(0.06))
      .stop()
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const remember = () => {
      for (const dot of dots) {
        places.current.set(nodeKey(dot.node), { x: dot.x ?? 0, y: dot.y ?? 0 })
      }
    }
    const tickFor = (ms: number, until: number) => {
      const end = performance.now() + ms
      while (run.alpha() > until && performance.now() < end) run.tick()
      remember()
    }
    let slice = 0
    if (known) {
      // Fewer of the same pages: they close up from where they are, or stay put without motion.
      run.alpha(calm ? 0 : 0.4)
    } else tickFor(SETTLE_MS, calm ? run.alphaMin() : 0.12)
    run.on('tick', () => {
      remember()
      redraw()
    })
    if (!calm) run.restart()
    else if (run.alpha() > run.alphaMin()) {
      // The rest of the way a little at a time, so the page still answers, and drawn once.
      const settle = () => {
        tickFor(SLICE_MS, run.alphaMin())
        slice = run.alpha() > run.alphaMin() ? requestAnimationFrame(settle) : 0
        if (!slice) redraw()
      }
      slice = requestAnimationFrame(settle)
    }
    sim.current = run
    overRef.current = null
    setOver(null)
    redraw()
    return () => {
      cancelAnimationFrame(slice)
      run.stop()
    }
  }, [dots, view, redraw])

  // biome-ignore lint/correctness/useExhaustiveDependencies: the picture is of these.
  useEffect(redraw, [redraw, colors, over, around])

  useEffect(() => {
    if (!box.current) return
    const sizes = new ResizeObserver(redraw)
    sizes.observe(box.current)
    return () => sizes.disconnect()
  }, [redraw])

  // Another page to be about: look at all of it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `around` asks for it.
  useEffect(() => {
    moved.current = false
    redraw()
  }, [around, redraw])

  const pointer = (event: { clientX: number; clientY: number }) => {
    const rect = canvas.current?.getBoundingClientRect()
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) }
  }
  /** A place on the screen, in the graph. */
  const inGraph = useCallback((at: { x: number; y: number }) => {
    const { clientWidth = 0, clientHeight = 0 } = canvas.current ?? {}
    const { x, y, zoom } = camera.current
    return { x: x + (at.x - clientWidth / 2) / zoom, y: y + (at.y - clientHeight / 2) / zoom }
  }, [])
  /** Zooms, keeping what is under `at` where it is. */
  const zoomBy = useCallback(
    (by: number, at?: { x: number; y: number }) => {
      const { clientWidth = 0, clientHeight = 0 } = canvas.current ?? {}
      const held = at ?? { x: clientWidth / 2, y: clientHeight / 2 }
      const before = inGraph(held)
      moved.current = true
      camera.current = { ...camera.current, zoom: clampZoom(camera.current.zoom * by) }
      const after = inGraph(held)
      camera.current.x += before.x - after.x
      camera.current.y += before.y - after.y
      redraw()
    },
    [inGraph, redraw],
  )

  // React's wheel listener can't stop the page from scrolling or zooming with it.
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const lines = event.deltaMode === 1 ? 16 : 1
      const by = Math.exp(-event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.0018))
      zoomBy(by, { x: event.clientX - rect.left, y: event.clientY - rect.top })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomBy])

  const dotAt = (at: { x: number; y: number }, reach: number): number | null => {
    const { x, y } = inGraph(at)
    let best: number | null = null
    let nearest = Number.POSITIVE_INFINITY
    dots.forEach((dot, i) => {
      const away = Math.hypot((dot.x ?? 0) - x, (dot.y ?? 0) - y) - dot.size
      if (away < reach / camera.current.zoom && away < nearest) {
        nearest = away
        best = i
      }
    })
    return best
  }
  const hover = (i: number | null) => {
    overRef.current = i
    setOver(i)
  }

  const fingers = useRef(new Map<number, { x: number; y: number }>())
  const press = useRef<{ dot: number | null; at: { x: number; y: number }; far: boolean } | null>(
    null,
  )
  const letGo = () => {
    const held = press.current?.dot
    const dot = held === null || held === undefined ? undefined : dots[held]
    if (dot) {
      dot.fx = null
      dot.fy = null
      sim.current?.alphaTarget(0)
    }
    press.current = null
  }

  const shown = over === null ? undefined : view.nodes[over]
  return (
    <div ref={box} className="relative min-h-0 flex-1 overflow-hidden" data-testid="graph">
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Graph of ${view.nodes.length} ${view.nodes.length === 1 ? 'page' : 'pages'} and ${view.lines.length} ${view.lines.length === 1 ? 'link' : 'links'}. ${around ? 'The list before it has a link to each page.' : 'Find a page by name to open it with the keyboard.'}`}
        className={`absolute inset-0 size-full touch-none select-none ${over === null ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
        onPointerDown={(event) => {
          // Control and a click is a Mac's right click: its menu swallows the release.
          if (event.button !== 0 || (event.ctrlKey && event.pointerType === 'mouse')) return
          event.currentTarget.setPointerCapture?.(event.pointerId)
          const at = pointer(event)
          fingers.current.set(event.pointerId, at)
          if (fingers.current.size > 1) {
            // Two fingers zoom: neither is dragging a page or about to open one.
            letGo()
            hover(null)
            return
          }
          const dot = dotAt(at, event.pointerType === 'mouse' ? 4 : 14)
          press.current = { dot, at, far: false }
          hover(dot)
        }}
        onPointerMove={(event) => {
          const at = pointer(event)
          if (event.pointerType === 'mouse' && event.buttons === 0 && press.current) {
            // Let go somewhere that didn't say so.
            fingers.current.delete(event.pointerId)
            letGo()
          }
          const last = fingers.current.get(event.pointerId)
          if (!last) {
            const dot = dotAt(at, 4)
            if (dot !== overRef.current) hover(dot)
            return
          }
          if (fingers.current.size > 1) {
            const other = [...fingers.current].find(([id]) => id !== event.pointerId)?.[1]
            fingers.current.set(event.pointerId, at)
            if (!other) return
            const was = Math.hypot(last.x - other.x, last.y - other.y)
            const is = Math.hypot(at.x - other.x, at.y - other.y)
            const middle = { x: (at.x + other.x) / 2, y: (at.y + other.y) / 2 }
            if (was > 0 && is > 0) zoomBy(is / was, middle)
            camera.current.x -= (at.x - last.x) / 2 / camera.current.zoom
            camera.current.y -= (at.y - last.y) / 2 / camera.current.zoom
            return
          }
          fingers.current.set(event.pointerId, at)
          const held = press.current
          if (!held) return
          if (!held.far && Math.hypot(at.x - held.at.x, at.y - held.at.y) < CLICK_SLOP) return
          const dot = held.dot === null ? undefined : dots[held.dot]
          if (!held.far) {
            held.far = true
            // What is dragged pulls its neighbours along.
            if (dot) sim.current?.alphaTarget(0.25).restart()
          }
          moved.current = true
          if (dot) {
            const to = inGraph(at)
            dot.fx = to.x
            dot.fy = to.y
          } else {
            camera.current.x -= (at.x - last.x) / camera.current.zoom
            camera.current.y -= (at.y - last.y) / camera.current.zoom
          }
          redraw()
        }}
        onPointerUp={(event) => {
          fingers.current.delete(event.pointerId)
          const held = press.current
          const node = held && !held.far && held.dot !== null ? view.nodes[held.dot] : undefined
          letGo()
          if (event.pointerType !== 'mouse') hover(null)
          if (node) onOpen(node)
        }}
        onPointerCancel={(event) => {
          fingers.current.delete(event.pointerId)
          letGo()
          hover(null)
        }}
        onPointerLeave={() => {
          if (!press.current) hover(null)
        }}
      />
      {shown ? (
        <p
          data-testid="graph-over"
          className="pointer-events-none absolute bottom-4 left-4 max-w-[calc(100%-7rem)] truncate rounded-lg border border-ash bg-paper-raised px-3 py-1.5 text-sm text-ink shadow-[var(--shadow-float)]"
        >
          {shown.title}{' '}
          <span className="text-ink-faint">
            {itemKindLabel(shown)} · {shown.links} {shown.links === 1 ? 'link' : 'links'}
          </span>
        </p>
      ) : null}
      <div className="absolute top-3 right-3 flex flex-col overflow-hidden rounded-lg border border-ash bg-paper-raised">
        <ZoomButton label="Zoom in" onClick={() => zoomBy(1.4)}>
          <Icon name="plus" className="size-4" />
        </ZoomButton>
        <ZoomButton label="Zoom out" onClick={() => zoomBy(1 / 1.4)}>
          <span aria-hidden="true" className="h-[1.5px] w-3 bg-current" />
        </ZoomButton>
        <ZoomButton
          label="Show everything"
          onClick={() => {
            moved.current = false
            redraw()
          }}
        >
          <Icon name="shrink" className="size-4" />
        </ZoomButton>
      </div>
    </div>
  )
}

function ZoomButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex size-9 items-center justify-center text-ink-soft hover:bg-paper-sunk hover:text-ink pointer-coarse:size-11"
    >
      {children}
    </button>
  )
}

interface Colors {
  groups: Record<string, string>
  line: string
  ink: string
  paper: string
  ring: string
  font: string
}

/** The colors of the look in use, now and whenever it changes. */
function watchColors(use: (colors: Colors) => void): () => void {
  const read = () => {
    const style = getComputedStyle(document.documentElement)
    const color = (name: string) => style.getPropertyValue(name).trim() || '#888'
    use({
      groups: Object.fromEntries(GROUPS.map((group) => [group.id, color(group.color)])),
      line: color('--ash-strong'),
      ink: color('--ink'),
      paper: color('--paper'),
      ring: color('--ink'),
      font: style.getPropertyValue('--type-ui').trim() || 'sans-serif',
    })
  }
  read()
  const looks = new MutationObserver(read)
  looks.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-scheme', 'style', 'class'],
  })
  const device = window.matchMedia?.('(prefers-color-scheme: dark)')
  device?.addEventListener('change', read)
  return () => {
    looks.disconnect()
    device?.removeEventListener('change', read)
  }
}

/** The whole graph in view, never closer than its real size. */
function fit(dots: Dot[], width: number, height: number): Camera {
  if (dots.length === 0) return { x: 0, y: 0, zoom: 1 }
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity]
  for (const { x = 0, y = 0, size } of dots) {
    left = Math.min(left, x - size)
    right = Math.max(right, x + size)
    top = Math.min(top, y - size)
    bottom = Math.max(bottom, y + size)
  }
  // Room at the sides for the names.
  const zoom = Math.min(1.6, (width - 120) / (right - left), (height - 100) / (bottom - top))
  return { x: (left + right) / 2, y: (top + bottom) / 2, zoom: clampZoom(zoom) }
}

interface Picture {
  width: number
  height: number
  dots: Dot[]
  lines: Array<[number, number]>
  near: Set<number>[]
  colors: Colors
  around: string | null
}

function paint(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  { width, height, dots, lines, near, colors, around }: Picture,
  camera: Camera,
  over: number | null,
) {
  const { zoom } = camera
  const toX = (x: number) => (x - camera.x) * zoom + width / 2
  const toY = (y: number) => (y - camera.y) * zoom + height / 2
  const lit = (i: number) => over === null || i === over || !!near[over]?.has(i)
  // Dots shrink more slowly than the space between them, so a far-off graph can still be read.
  const radius = (dot: Dot) => Math.max(1.5, dot.size * zoom ** 0.75)

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  const strokeLines = (which: (a: number, b: number) => boolean, color: string, alpha: number) => {
    ctx.beginPath()
    for (const [a, b] of lines) {
      const from = dots[a]
      const to = dots[b]
      if (!from || !to || !which(a, b)) continue
      ctx.moveTo(toX(from.x ?? 0), toY(from.y ?? 0))
      ctx.lineTo(toX(to.x ?? 0), toY(to.y ?? 0))
    }
    ctx.strokeStyle = color
    ctx.globalAlpha = alpha
    ctx.stroke()
  }
  ctx.lineWidth = Math.min(1.5, Math.max(0.6, zoom))
  if (over === null) strokeLines(() => true, colors.line, 0.8)
  else {
    strokeLines((a, b) => a !== over && b !== over, colors.line, 0.2)
    ctx.lineWidth = 1.75
    strokeLines((a, b) => a === over || b === over, colors.ink, 0.6)
  }

  dots.forEach((dot, i) => {
    const x = toX(dot.x ?? 0)
    const y = toY(dot.y ?? 0)
    ctx.globalAlpha = lit(i) ? 1 : 0.2
    ctx.fillStyle = colors.groups[groupOf(dot.node.kind)] ?? colors.ink
    ctx.beginPath()
    ctx.arc(x, y, radius(dot), 0, Math.PI * 2)
    ctx.fill()
    if (i === over || nodeKey(dot.node) === around) {
      ctx.strokeStyle = colors.ring
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(x, y, radius(dot) + 3, 0, Math.PI * 2)
      ctx.stroke()
    }
  })

  // Names: the page pointed at and what it links to, then the best joined, while there is room.
  ctx.font = `12px ${colors.font}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.lineJoin = 'round'
  const first = (i: number) =>
    i === over || nodeKey(dots[i]?.node ?? { space: '', path: '' }) === around
      ? 2
      : over !== null && lit(i)
        ? 1
        : 0
  const order = dots
    .map((_, i) => i)
    .filter(lit)
    .sort((a, b) => first(b) - first(a) || (dots[b]?.node.links ?? 0) - (dots[a]?.node.links ?? 0))
  const taken: Array<[number, number, number, number]> = []
  for (const i of order) {
    // Fewer from far off, where they would cover the dots.
    if (taken.length >= 15 + 110 * Math.min(1, zoom)) break
    const dot = dots[i]
    if (!dot) continue
    const x = toX(dot.x ?? 0)
    const y = toY(dot.y ?? 0) + radius(dot) + 4
    if (x < -80 || x > width + 80 || y < -20 || y > height + 20) continue
    const name = short(dot.node.title)
    const half = ctx.measureText(name).width / 2 + 3
    const place: (typeof taken)[number] = [x - half, y - 1, x + half, y + 14]
    if (first(i) < 2 && taken.some((t) => overlaps(t, place))) continue
    taken.push(place)
    ctx.globalAlpha = 1
    // Kept readable over the lines.
    ctx.strokeStyle = colors.paper
    ctx.lineWidth = 3
    ctx.strokeText(name, x, y)
    ctx.fillStyle = colors.ink
    ctx.fillText(name, x, y)
  }
  ctx.globalAlpha = 1
}

const short = (title: string) => (title.length > 32 ? `${title.slice(0, 31).trimEnd()}…` : title)

const overlaps = (
  a: [number, number, number, number],
  b: [number, number, number, number],
): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
