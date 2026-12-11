// Today's sky in 3D (docs/PLAN-today-sky.md R10 to R17), drawn with three.js inside the sky band's
// picture area, behind the words. A glowing sun at its real place, a lit moon sphere showing its
// real phase, stars that turn slowly after dark, clouds that drift with the real wind, and rain,
// snow or fog from the weather. Loaded on its own, only for the Sky look; TodaySky keeps the flat
// sky when this can't start (no WebGL, software 3D) and until its first picture is drawn.

import { useEffect, useRef } from 'react'
import {
  AdditiveBlending,
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshLambertMaterial,
  OrthographicCamera,
  Points,
  PointsMaterial,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  WebGLRenderer,
} from 'three'
import { softwareGraphics } from '../../../components/seasonal/gpu'
import { IDLE_MS } from '../../../components/seasonal/snowLedges'
import {
  cloudDrift,
  cloudPlan,
  cloudTint,
  moonLight,
  precipitationCount,
  rainSlant,
  STAR_TURN_DEG_S,
  starBrightness,
  type Wind,
} from './skyMotion'
import type { SkyPhase } from './sunMoon'
import type { SkyWeatherKind } from './TodaySky'

export interface Sky3DProps {
  phase: SkyPhase
  /** In percent of the picture area: x across, y down from the top. */
  sun: { x: number; y: number } | null
  moon: { x: number; y: number; age: number } | null
  weather: SkyWeatherKind
  wind: Wind | null
  /** One picture, no motion (reduce motion, Small touches Still or Off). */
  still: boolean
  /** Rest while a meeting records. */
  paused: boolean
  /** The first picture is on screen: the flat sky can go. */
  onReady: () => void
  /** 3D can't run here: keep the flat sky. */
  onFail: () => void
}

const FRAME_S = 1 / 30

/** A small seeded random, so the stars and clouds sit in the same places every visit. */
function seeded(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function texture(size: number, paint: (g: CanvasRenderingContext2D, s: number) => void) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')
  if (g) paint(g, size)
  const t = new CanvasTexture(c)
  t.colorSpace = SRGBColorSpace
  return t
}

const radial = (stops: [number, string][]) => (g: CanvasRenderingContext2D, s: number) => {
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
  for (const [at, colour] of stops) gr.addColorStop(at, colour)
  g.fillStyle = gr
  g.fillRect(0, 0, s, s)
}

/** A cloud puff: soft round, lighter on top where the sky lights it. */
function puffPaint(g: CanvasRenderingContext2D, s: number) {
  radial([
    [0, 'rgba(255,255,255,1)'],
    [0.55, 'rgba(255,255,255,0.85)'],
    [1, 'rgba(255,255,255,0)'],
  ])(g, s)
  g.globalCompositeOperation = 'source-atop'
  const shade = g.createLinearGradient(0, 0, 0, s)
  shade.addColorStop(0, 'rgba(255,255,255,0)')
  shade.addColorStop(1, 'rgba(150,160,180,0.45)')
  g.fillStyle = shade
  g.fillRect(0, 0, s, s)
}

/** The moon's face: pale, with darker seas, the same every night. */
function moonPaint(g: CanvasRenderingContext2D, s: number) {
  g.fillStyle = '#e9e5da'
  g.fillRect(0, 0, s, s)
  const r = seeded(7)
  for (let i = 0; i < 26; i++) {
    const x = r() * s
    const y = s * 0.2 + r() * s * 0.6
    const rad = s * (0.02 + r() * 0.07)
    const gr = g.createRadialGradient(x, y, 0, x, y, rad)
    gr.addColorStop(0, 'rgba(120,118,112,0.55)')
    gr.addColorStop(1, 'rgba(120,118,112,0)')
    g.fillStyle = gr
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2)
  }
}

const STAR_VERTEX = `
attribute float aSize;
attribute float aPhase;
uniform float uRatio;
varying float vPhase;
void main() {
  vPhase = aPhase;
  gl_PointSize = aSize * uRatio;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`
const STAR_FRAGMENT = `
uniform float uTime;
uniform float uBright;
varying float vPhase;
void main() {
  float d = length(gl_PointCoord - vec2(0.5));
  float a = smoothstep(0.5, 0.0, d);
  float twinkle = 0.65 + 0.35 * sin(uTime * (0.8 + fract(vPhase * 7.0)) + vPhase * 6.2831);
  gl_FragColor = vec4(0.99, 0.97, 0.92, a * uBright * twinkle);
}`

interface Cloud {
  group: Group
  x: number
  y: number
  w: number
  depth: number
  bob: number
}
interface Drop {
  x: number
  y: number
  v: number
  len: number
  ph: number
}

export default function Sky3D(props: Sky3DProps) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const nudge = useRef<() => void>(() => {})
  const { phase, sun, moon, weather, wind, still, paused } = props

  // biome-ignore lint/correctness/useExhaustiveDependencies: the running sky reads `latest`
  useEffect(() => {
    nudge.current()
  }, [
    phase,
    sun?.x,
    sun?.y,
    moon?.x,
    moon?.y,
    moon?.age,
    weather.clouds,
    weather.rain,
    weather.snow,
    weather.fog,
    wind?.speed,
    wind?.from,
    still,
    paused,
  ])

  useEffect(() => {
    const host = ref.current
    if (!host) return
    const canvas = document.createElement('canvas')
    canvas.dataset.sky = '3d'
    canvas.className = 'absolute inset-0 h-full w-full'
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
      latest.current.onFail()
      return
    }
    // R10: software 3D would spend the processor on a decoration; the flat sky stays instead.
    if (softwareGraphics(renderer.getContext())) {
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
      latest.current.onFail()
      return
    }
    renderer.setClearColor(0x000000, 0)
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    renderer.setPixelRatio(ratio)

    const scene = new Scene()
    // World units are CSS pixels; y goes up, so a point `py` pixels down the box sits at y = -py.
    const camera = new OrthographicCamera(0, 1, 0, -1, -200, 200)
    camera.position.z = 100
    const owned: { dispose: () => void }[] = []
    const own = <T extends { dispose: () => void }>(x: T) => {
      owned.push(x)
      return x
    }

    const glow = own(
      texture(
        128,
        radial([
          [0, 'rgba(255,255,255,1)'],
          [0.18, 'rgba(255,250,230,0.9)'],
          [0.4, 'rgba(255,230,170,0.35)'],
          [1, 'rgba(255,220,150,0)'],
        ]),
      ),
    )
    const dot = own(
      texture(
        32,
        radial([
          [0, 'rgba(255,255,255,1)'],
          [0.5, 'rgba(255,255,255,0.7)'],
          [1, 'rgba(255,255,255,0)'],
        ]),
      ),
    )
    const puff = own(texture(64, puffPaint))
    const moonFace = own(texture(256, moonPaint))

    // The sun: a bright core in a slow halo.
    const sunGroup = new Group()
    const halo = new Sprite(
      own(new SpriteMaterial({ map: glow, transparent: true, depthWrite: false, opacity: 0.6 })),
    )
    const core = new Sprite(
      own(new SpriteMaterial({ map: glow, transparent: true, depthWrite: false })),
    )
    halo.material.blending = AdditiveBlending
    sunGroup.add(halo, core)
    sunGroup.position.z = 5
    scene.add(sunGroup)

    // The moon: a sphere lit from where the sun is, so its lit part is its real phase.
    const moonMesh = new Mesh(
      own(new SphereGeometry(1, 48, 32)),
      own(new MeshLambertMaterial({ map: moonFace, color: new Color('#f6f1e4') })),
    )
    const moonGlow = new Sprite(
      own(new SpriteMaterial({ map: glow, transparent: true, depthWrite: false, opacity: 0.2 })),
    )
    moonGlow.material.color = new Color('#dfe6ff')
    const sunlight = new DirectionalLight(0xffffff, 3)
    const earthshine = new AmbientLight(0x9fb2dc, 0.45)
    scene.add(moonGlow, moonMesh, sunlight, sunlight.target, earthshine)

    // Stars turn about a pole above and left of the box.
    const starGroup = new Group()
    const starGeo = own(new BufferGeometry())
    const starUniforms = { uTime: { value: 0 }, uBright: { value: 0 }, uRatio: { value: ratio } }
    const starMat = own(
      new ShaderMaterial({
        uniforms: starUniforms,
        vertexShader: STAR_VERTEX,
        fragmentShader: STAR_FRAGMENT,
        transparent: true,
        depthWrite: false,
      }),
    )
    starGroup.add(new Points(starGeo, starMat))
    starGroup.position.z = -20
    scene.add(starGroup)

    // A shooting star now and then, at night.
    const meteorGeo = own(new BufferGeometry())
    meteorGeo.setAttribute('position', new BufferAttribute(new Float32Array(6), 3))
    meteorGeo.setAttribute(
      'color',
      new BufferAttribute(new Float32Array([1, 1, 1, 0.9, 1, 1, 1, 0]), 4),
    )
    const meteor = new LineSegments(
      meteorGeo,
      own(new LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })),
    )
    meteor.visible = false
    scene.add(meteor)
    let meteorAt = 25 + Math.random() * 60
    let meteorT = -1
    let meteorFrom = { x: 0, y: 0 }

    const cloudLayer = new Group()
    cloudLayer.position.z = 10
    scene.add(cloudLayer)
    let clouds: Cloud[] = []
    let lastW = 1
    const cloudMat = own(
      new SpriteMaterial({ map: puff, transparent: true, depthWrite: false, opacity: 0.85 }),
    )

    const rainGeo = own(new BufferGeometry())
    const rainMat = own(
      new LineBasicMaterial({ color: new Color(0.78, 0.85, 0.96), transparent: true }),
    )
    const rainLines = new LineSegments(rainGeo, rainMat)
    rainLines.position.z = 20
    const snowGeo = own(new BufferGeometry())
    const snowMat = own(
      new PointsMaterial({
        map: dot,
        size: 3,
        sizeAttenuation: false,
        transparent: true,
        depthWrite: false,
      }),
    )
    const snowPoints = new Points(snowGeo, snowMat)
    snowPoints.position.z = 20
    scene.add(rainLines, snowPoints)
    let drops: Drop[] = []
    let flakes: Drop[] = []

    const fog: Sprite[] = [0, 1, 2].map(() => {
      const s = new Sprite(
        own(new SpriteMaterial({ map: dot, transparent: true, depthWrite: false, opacity: 0.3 })),
      )
      s.position.z = 30
      scene.add(s)
      return s
    })

    let W = 0
    let H = 0
    let u = 1
    let t = 0
    let built = ''
    let ready = false
    let broken = false
    let visible = true
    let frame = 0
    let last = 0
    let lastInput = performance.now()

    const buildStars = () => {
      const pole = { x: W * 0.12, y: H * 0.9 }
      const reach = Math.hypot(W - pole.x, H + pole.y) + 10
      const n = Math.min(900, Math.round((Math.PI * reach * reach) / 1500))
      const r = seeded(11)
      const pos = new Float32Array(n * 3)
      const size = new Float32Array(n)
      const ph = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const a = r() * Math.PI * 2
        const d = Math.sqrt(r()) * reach
        pos[i * 3] = Math.cos(a) * d
        pos[i * 3 + 1] = Math.sin(a) * d
        size[i] = r() < 0.15 ? 2.6 : 1.4 + r() * 0.8
        ph[i] = r()
      }
      starGeo.setAttribute('position', new BufferAttribute(pos, 3))
      starGeo.setAttribute('aSize', new BufferAttribute(size, 1))
      starGeo.setAttribute('aPhase', new BufferAttribute(ph, 1))
      starGroup.position.x = pole.x
      starGroup.position.y = pole.y
    }

    const buildClouds = () => {
      // A resize keeps each cloud where it was across the band, rather than starting over.
      const before = clouds.map((c) => c.x / Math.max(1, lastW))
      for (const c of clouds) cloudLayer.remove(c.group)
      clouds = []
      const p = latest.current
      const plan = cloudPlan(p.weather)
      const r = seeded(23)
      const mat = cloudMat
      for (let i = 0; i < plan.count; i++) {
        const depth = 0.65 + r() * 0.45
        const w = H * 0.75 * plan.scale * depth * (0.8 + r() * 0.5)
        const group = new Group()
        const parts = 5 + Math.floor(r() * 4)
        for (let k = 0; k < parts; k++) {
          const s = new Sprite(mat)
          const along = (k / (parts - 1) - 0.5) * w * 0.8
          const lift = Math.sin((k / (parts - 1)) * Math.PI) * w * 0.12
          const size = w * (0.3 + r() * 0.22) * (1 - Math.abs(along) / w)
          s.scale.set(size * 1.5, size, 1)
          s.position.set(along, lift + (r() - 0.5) * w * 0.06, k * 0.01)
          group.add(s)
        }
        const cloud = {
          group,
          x: ((i + r() * 0.6) / Math.max(1, plan.count)) * (W + w) - w / 2,
          y: H * (0.12 + r() * 0.42),
          w,
          depth,
          bob: r() * 6.28,
        }
        const kept = before[i]
        if (kept !== undefined) cloud.x = kept * W
        group.position.z = depth
        cloudLayer.add(group)
        clouds.push(cloud)
      }
      lastW = W
      tintClouds()
    }

    /** True when the band's text is light, as in a dark theme, so clouds stay faint behind it. */
    const lightInk = () => {
      const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(getComputedStyle(host).color)
      if (!m) return false
      return 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]) > 150
    }

    const tintClouds = () => {
      const p = latest.current
      const plan = cloudPlan(p.weather)
      const [cr, cg, cb] = cloudTint(p.phase, plan.grey)
      cloudMat.color.setRGB(cr, cg, cb)
      cloudMat.opacity = p.phase === 'night' ? 0.5 : lightInk() ? 0.4 : 0.85
    }

    const buildPrecipitation = () => {
      const p = latest.current
      const n = precipitationCount(p.weather, W, H)
      const r = seeded(31)
      const make = (count: number, v: [number, number], len: [number, number]) =>
        Array.from({ length: count }, () => ({
          x: r() * W,
          y: r() * H,
          v: v[0] + r() * (v[1] - v[0]),
          len: len[0] + r() * (len[1] - len[0]),
          ph: r() * 6.28,
        }))
      drops = make(n.rain, [380, 520], [8, 14])
      flakes = make(n.snow, [22, 40], [0, 0])
      rainGeo.setAttribute('position', new BufferAttribute(new Float32Array(drops.length * 6), 3))
      snowGeo.setAttribute('position', new BufferAttribute(new Float32Array(flakes.length * 3), 3))
    }

    const size = () => {
      const r = host.getBoundingClientRect()
      W = Math.max(1, r.width)
      H = Math.max(1, r.height)
      u = Math.min(1.2, Math.max(0.55, H / 150))
      renderer.setSize(W, H, false)
      camera.right = W
      camera.bottom = -H
      camera.updateProjectionMatrix()
      buildStars()
      built = ''
    }

    /** Puts the props' sun, moon, weather and time of day into the scene. */
    const apply = () => {
      const p = latest.current
      const key = `${p.weather.clouds}${p.weather.rain}${p.weather.snow}|${Math.round(W)}x${Math.round(H)}`
      if (key !== built) {
        buildClouds()
        buildPrecipitation()
        built = key
      } else tintClouds()
      const warm = p.phase === 'dawn' || p.phase === 'dusk'
      sunGroup.visible = p.sun !== null
      if (p.sun) {
        const r = 20 * u
        sunGroup.position.set((p.sun.x / 100) * W, -(p.sun.y / 100) * H, 5)
        core.scale.set(r * 2.6, r * 2.6, 1)
        core.material.color = new Color(warm ? '#ffc58a' : '#fff4cf')
        halo.material.color = new Color(warm ? '#ff9c5a' : '#ffe39a')
        halo.material.opacity = p.weather.clouds === 2 ? 0.3 : 0.6
      }
      const showMoon = p.moon !== null
      moonMesh.visible = showMoon
      moonGlow.visible = showMoon
      if (p.moon) {
        const r = 17 * u
        const x = (p.moon.x / 100) * W
        const y = -(p.moon.y / 100) * H
        moonMesh.position.set(x, y, 0)
        moonMesh.scale.set(r, r, r)
        moonGlow.position.set(x, y, -1)
        moonGlow.scale.set(r * 5, r * 5, 1)
        const [lx, ly, lz] = moonLight(p.moon.age)
        sunlight.position.set(x + lx * 100, y + ly * 100, lz * 100)
        sunlight.target.position.set(x, y, 0)
        moonGlow.material.opacity = 0.08 + 0.14 * ((1 - Math.cos(2 * Math.PI * p.moon.age)) / 2)
      }
      starUniforms.uBright.value = starBrightness(p.phase) * (p.weather.clouds === 2 ? 0.4 : 1)
      rainMat.opacity = p.phase === 'night' ? 0.3 : 0.45
      snowMat.opacity = p.phase === 'night' ? 0.7 : 0.9
      const night = p.phase === 'night'
      fog.forEach((s, i) => {
        s.visible = p.weather.fog
        s.material.color.setRGB(night ? 0.35 : 0.94, night ? 0.38 : 0.95, night ? 0.46 : 0.96)
        s.scale.set(W * 1.1, H * (0.45 + i * 0.12), 1)
      })
      if (p.still) meteor.visible = false
      // The sun's halo, at rest size, so a still picture has it too.
      halo.scale.set(20 * u * 6.5, 20 * u * 6.5, 1)
    }

    const step = (dt: number) => {
      t += dt
      const p = latest.current
      starGroup.rotation.z = (-t * STAR_TURN_DEG_S * Math.PI) / 180
      starUniforms.uTime.value = t
      const breathe = 1 + 0.05 * Math.sin(t * 0.8)
      const r = 20 * u * 6.5 * breathe
      halo.scale.set(r, r, 1)
      halo.material.rotation = t * 0.02
      const drift = cloudDrift(p.wind)
      for (const c of clouds) {
        c.x += drift * c.depth * dt
        if (drift > 0 && c.x - c.w * 0.7 > W) c.x = -c.w * 0.7
        if (drift < 0 && c.x + c.w * 0.7 < 0) c.x = W + c.w * 0.7
      }
      const slant = rainSlant(drift)
      for (const d of drops) {
        d.y += d.v * dt
        d.x += slant * d.v * dt
        if (d.y - d.len > H) {
          d.y = -Math.random() * 20
          d.x = Math.random() * (W + 40) - 20
        }
        if (d.x > W + 20) d.x -= W + 40
        if (d.x < -20) d.x += W + 40
      }
      for (const f of flakes) {
        f.y += f.v * dt
        f.ph += dt * 1.2
        f.x += (Math.cos(f.ph) * 8 + drift * 0.6) * dt
        if (f.y > H + 4) {
          f.y = -4
          f.x = Math.random() * W
        }
        if (f.x > W + 4) f.x -= W + 8
        if (f.x < -4) f.x += W + 8
      }
      // R12: now and then, a shooting star crosses the night.
      if (p.phase === 'night' && p.weather.clouds < 2) {
        meteorAt -= dt
        if (meteorAt <= 0 && meteorT < 0) {
          meteorT = 0
          meteorFrom = { x: W * (0.3 + Math.random() * 0.6), y: H * (0.05 + Math.random() * 0.3) }
          meteorAt = 60 + Math.random() * 90
        }
      }
      if (meteorT >= 0) {
        meteorT += dt
        const k = meteorT / 0.7
        if (k >= 1) meteorT = -1
        meteor.visible = k < 1
        const head = { x: meteorFrom.x - k * 120 * u, y: meteorFrom.y + k * 50 * u }
        const pos = meteorGeo.getAttribute('position') as BufferAttribute
        pos.setXYZ(0, head.x, -head.y, 25)
        pos.setXYZ(1, head.x + 30 * u, -(head.y - 12 * u), 25)
        pos.needsUpdate = true
      }
    }

    const draw = () => {
      for (const c of clouds) {
        c.group.position.x = c.x
        c.group.position.y = -c.y + Math.sin(t * 0.25 + c.bob) * 1.5
      }
      if (drops.length) {
        const pos = rainGeo.getAttribute('position') as BufferAttribute
        const slant = rainSlant(cloudDrift(latest.current.wind))
        drops.forEach((d, i) => {
          pos.setXYZ(i * 2, d.x, -d.y, 0)
          pos.setXYZ(i * 2 + 1, d.x - slant * d.len, -(d.y - d.len), 0)
        })
        pos.needsUpdate = true
      }
      rainGeo.setDrawRange(0, drops.length * 2)
      if (flakes.length) {
        const pos = snowGeo.getAttribute('position') as BufferAttribute
        flakes.forEach((f, i) => {
          pos.setXYZ(i, f.x, -f.y, 0)
        })
        pos.needsUpdate = true
      }
      snowGeo.setDrawRange(0, flakes.length)
      fog.forEach((s, i) => {
        s.position.set(
          W / 2 + Math.sin(t * 0.05 + i * 2.1) * W * 0.12,
          -H * (0.62 + i * 0.12),
          30 + i,
        )
      })
      renderer.render(scene, camera)
    }

    const fail = () => {
      if (broken) return
      broken = true
      cancelAnimationFrame(frame)
      latest.current.onFail()
    }

    const paint = () => {
      try {
        apply()
        draw()
        if (!ready) {
          ready = true
          latest.current.onReady()
        }
      } catch {
        fail()
      }
    }

    // R15: frames only while something can move and someone can see it.
    const moving = () => {
      const p = latest.current
      return (
        !broken &&
        !p.still &&
        !p.paused &&
        visible &&
        !document.hidden &&
        performance.now() - lastInput < IDLE_MS
      )
    }

    const tick = (now: number) => {
      frame = 0
      if (!moving()) {
        // Resting mid-flight would leave a shooting star hanging in the sky.
        if (meteor.visible) {
          meteor.visible = false
          meteorT = -1
          try {
            renderer.render(scene, camera)
          } catch {
            fail()
          }
        }
        return
      }
      const dt = (now - last) / 1000
      if (dt >= FRAME_S) {
        last = now
        try {
          step(Math.min(dt, 0.1))
          draw()
        } catch {
          fail()
          return
        }
      }
      frame = requestAnimationFrame(tick)
    }

    const wake = () => {
      if (frame || !moving()) return
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }

    nudge.current = () => {
      if (broken) return
      paint()
      wake()
    }

    const input = () => {
      lastInput = performance.now()
      wake()
    }
    const resized = () => {
      if (broken) return
      size()
      paint()
    }
    const lost = (e: Event) => {
      e.preventDefault()
      fail()
    }
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resized) : null
    ro?.observe(host)
    const io =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((es) => {
            visible = es.some((e) => e.isIntersecting)
            wake()
          })
        : null
    io?.observe(host)
    window.addEventListener('pointermove', input, { passive: true })
    window.addEventListener('keydown', input)
    window.addEventListener('wheel', input, { passive: true })
    window.addEventListener('touchstart', input, { passive: true })
    document.addEventListener('visibilitychange', wake)
    canvas.addEventListener('webglcontextlost', lost)

    size()
    paint()
    wake()

    return () => {
      broken = true
      cancelAnimationFrame(frame)
      ro?.disconnect()
      io?.disconnect()
      window.removeEventListener('pointermove', input)
      window.removeEventListener('keydown', input)
      window.removeEventListener('wheel', input)
      window.removeEventListener('touchstart', input)
      document.removeEventListener('visibilitychange', wake)
      canvas.removeEventListener('webglcontextlost', lost)
      nudge.current = () => {}
      for (const x of owned) x.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    }
  }, [])

  return (
    <div ref={ref} aria-hidden className="sky-3d absolute inset-0" data-testid="today-sky-3d" />
  )
}
