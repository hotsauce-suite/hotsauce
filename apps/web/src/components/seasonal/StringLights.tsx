// S8: a string of bulbs in the Hotsauce colours along the top of the window, Dec 10 to Jan 6.
// Decoration only: it never takes a click. The twinkle is CSS (seasonal.css), still on Still.

import { useEffect, useState } from 'react'

const SPACING = 56
const COLOURS = ['#ff6a3d', '#ee9a46', '#a9c77a', '#fff1d6', '#6fb3c4']

function useWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  return width
}

export function StringLights() {
  const width = useWidth()
  const count = Math.max(4, Math.floor(width / SPACING))
  const gap = width / count
  let wire = 'M0 1'
  for (let i = 0; i < count; i++) wire += ` Q${(i + 0.5) * gap} 13 ${(i + 1) * gap} 1`
  return (
    <div aria-hidden="true" data-testid="string-lights" className="string-lights">
      <svg width={width} height="16" className="string-lights-wire" aria-hidden="true">
        <path d={wire} fill="none" stroke="currentColor" strokeWidth="1.2" />
      </svg>
      {Array.from({ length: count }, (_, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: bulbs are fixed by position
          key={i}
          className="string-lights-bulb"
          style={
            {
              left: `${(i + 0.5) * gap}px`,
              '--bulb': COLOURS[i % COLOURS.length],
              '--twinkle-delay': `${((i * 0.37) % 2.8).toFixed(2)}s`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  )
}
