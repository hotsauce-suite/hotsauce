import type { Invitation } from '@hotsauce/format'
import { useRef, useState } from 'react'

export const designs = {
  garden: ['Garden', '#fff6df', '#294c36', '#c94327'],
  midnight: ['Midnight', '#172343', '#fff2cf', '#efbd70'],
  citrus: ['Citrus', '#ffdb82', '#512817', '#cd4009'],
  ribbon: ['Ribbon', '#ffdce0', '#782138', '#be203e'],
} as const

function Ornament({ theme }: { theme: Invitation['theme'] }) {
  return (
    <svg
      viewBox="0 0 260 94"
      aria-hidden="true"
      className="mx-auto w-52 max-w-full"
      fill="currentColor"
    >
      {theme === 'garden' ? (
        <g>
          <path
            d="M130 88Q107 40 31 54M130 88Q168 40 229 54M130 88V33"
            stroke="#335b3c"
            strokeWidth="2"
            fill="none"
          />
          {[1, -1].map((side) => (
            <g key={side} transform={side === 1 ? '' : 'translate(260 0) scale(-1 1)'}>
              <path
                fill="#335b3c"
                d="M96 63Q69 19 54 29Q67 57 96 63M112 75Q80 61 62 80Q97 90 112 75M50 54Q30 64 23 79Q47 75 50 54"
              />
              <g transform="translate(37 46) scale(.56)">{flower()}</g>
            </g>
          ))}
          <g transform="translate(130 36)">{flower()}</g>
        </g>
      ) : theme === 'midnight' ? (
        <>
          <path d="M142 8a38 38 0 1 0 27 56A37 37 0 0 1 142 8" />
          {[34, 71, 154, 191, 226].map((x) => (
            <path
              key={x}
              transform={`translate(${x} ${(x % 3) * 16 + 22})`}
              d="M0 -16Q1 0 11 0Q1 1 0 16Q-1 1 -11 0Q-1 -1 0 -16"
            />
          ))}
        </>
      ) : theme === 'citrus' ? (
        [65, 130, 195].map((x) => (
          <g key={x} transform={`translate(${x} ${x === 130 ? 62 : 42})`}>
            <circle r="30" />
            <path d="M0 -27Q0 -45 27 -40Q15 -26 0 -27" fill="#45643b" />
            <circle r="23" fill="none" stroke="#ffefbd" strokeWidth="3" />
            {[0, 45, 90, 135].map((a) => (
              <path
                key={a}
                transform={`rotate(${a})`}
                d="M0 -23V23"
                stroke="#ffefbd"
                strokeWidth="2"
              />
            ))}
          </g>
        ))
      ) : (
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="5"
          d="M15 74C103 94 90 30 130 40C16 76 61 -46 130 40C194 -46 245 76 130 40C169 30 166 96 245 74M130 40L106 91M130 40L156 91"
        />
      )}
    </svg>
  )
}
function flower() {
  return (
    <>
      {[0, 60, 120, 180, 240, 300].map((angle) => (
        <ellipse key={angle} transform={`rotate(${angle})`} cy="-16" rx="12" ry="17" />
      ))}
      <circle r="10" fill="#f8b331" />
    </>
  )
}

// Relative luminance (sRGB). Keep the theme ink when it still has 4.5:1 contrast.
function luminance(hex: string) {
  const linear = (i: number) => {
    const x = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
}

export function cardStyle(event: Invitation) {
  const [, paper, ink, highlight] = designs[event.theme]
  const backgroundColor = event.background ?? paper
  const light = luminance(backgroundColor)
  const contrast = (hex: string) => {
    const other = luminance(hex)
    return (Math.max(light, other) + 0.05) / (Math.min(light, other) + 0.05)
  }
  const color = contrast(ink) >= 4.5 ? ink : light > 0.179 ? '#000000' : '#ffffff'
  const accent = event.background && contrast(highlight) < 3 ? color : highlight
  const texture = {
    dots: `radial-gradient(${accent}30 1px, transparent 1.5px) 0 0 / 15px 15px`,
    stripes: `repeating-linear-gradient(135deg, ${accent}0d 0 7px, transparent 7px 17px)`,
    wash: `linear-gradient(150deg, ${accent}24, transparent 45%, transparent 65%, ${accent}18)`,
  }
  return {
    color,
    accent,
    background: event.pattern ? `${texture[event.pattern]} ${backgroundColor}` : backgroundColor,
  }
}

function Picture({ event, src }: { event: Invitation; src: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const gif = src.startsWith('data:image/gif;')
  const [paused, setPaused] = useState(
    () => gif && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  const backdrop = event.layout === 'background'
  const size = backdrop
    ? 'absolute inset-0 h-full w-full object-cover opacity-20'
    : event.layout === 'banner'
      ? 'aspect-[2/1] w-full rounded-lg object-cover'
      : 'mx-auto max-h-64 max-w-full object-contain'
  return (
    <>
      <div className={backdrop ? 'pointer-events-none absolute inset-0 -z-10' : 'w-full'}>
        <img
          src={src}
          alt={event.alt ?? ''}
          className={gif && paused ? 'hidden' : size}
          onLoad={(e) => {
            const target = canvas.current
            if (!target) return
            const img = e.currentTarget
            const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight))
            target.width = Math.max(1, Math.round(img.naturalWidth * scale))
            target.height = Math.max(1, Math.round(img.naturalHeight * scale))
            target.getContext('2d')?.drawImage(img, 0, 0, target.width, target.height)
          }}
        />
        {gif && (
          <canvas
            ref={canvas}
            role={event.alt ? 'img' : undefined}
            aria-label={event.alt || undefined}
            aria-hidden={event.alt ? undefined : true}
            className={paused ? size : 'hidden'}
          />
        )}
      </div>
      {gif && (
        <button
          type="button"
          className="rounded-full border px-3 py-1 font-sans text-xs"
          onClick={() => setPaused(!paused)}
        >
          {paused ? 'Play GIF' : 'Pause GIF'}
        </button>
      )}
    </>
  )
}

export function InvitationCard({
  event,
  title,
  description,
}: {
  event: Invitation
  title: string
  description: string
}) {
  const { background, color, accent } = cardStyle(event)
  const when = new Date(`${event.date}T${event.time}Z`)
  const format = (options: Intl.DateTimeFormatOptions) =>
    when.toLocaleString('en-US', { ...options, timeZone: 'UTC' })
  return (
    <article
      data-testid="invitation"
      style={{
        background,
        color,
        outline: '1px solid',
        outlineOffset: '-12px',
        fontFamily: 'Georgia, serif',
      }}
      className="relative isolate mx-auto flex min-h-[460px] w-full max-w-[470px] flex-col items-center justify-center gap-5 rounded-sm px-8 py-12 text-center shadow-xl [overflow-wrap:anywhere]"
    >
      {event.image ? (
        <Picture
          key={`${event.image.slice(0, 64)}:${event.image.length}:${event.image.slice(-16)}`}
          event={event}
          src={event.image}
        />
      ) : (
        <div style={{ color: accent }}>
          <Ornament theme={event.theme} />
        </div>
      )}
      <p className="font-sans text-[11px] font-semibold uppercase tracking-[.24em]">
        You’re invited
      </p>
      <h2 className="w-full text-balance text-[clamp(2.25rem,5vw,3.75rem)] italic leading-[1.02]">
        {title || 'Your celebration'}
      </h2>
      <span className="w-12 border-t" style={{ color: accent }} />
      <div className="text-xl">
        {event.date && event.time && Number.isFinite(when.valueOf()) ? (
          <>
            {format({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
            <br />
            {format({ hour: 'numeric', minute: '2-digit' })} {event.zone}
          </>
        ) : (
          'Date to come'
        )}
      </div>
      <div className="w-full text-lg">
        {event.venue || 'Location to come'}
        <p className="mt-1 text-base italic">
          {event.host && 'Hosted by '}
          {event.host}
        </p>
      </div>
      {description && <p className="w-full whitespace-pre-line text-base">{description}</p>}
    </article>
  )
}
