import type { Invitation } from '@hotsauce/format'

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

export function InvitationCard({
  event,
  title,
  description,
}: {
  event: Invitation
  title: string
  description: string
}) {
  const [, background, color, accent] = designs[event.theme]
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
      className="mx-auto flex min-h-[460px] w-full max-w-[470px] flex-col items-center justify-center gap-5 rounded-sm px-8 py-12 text-center shadow-xl [overflow-wrap:anywhere]"
    >
      <div style={{ color: accent }}>
        <Ornament theme={event.theme} />
      </div>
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
