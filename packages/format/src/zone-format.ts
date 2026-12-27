// Date formatters for a time zone, kept for reuse. Building an Intl.DateTimeFormat costs about
// 60 µs and reusing one about 4 µs, and lists with due times read the member's zone for every
// timed task. Zones come from raw request values and are case-insensitive, so the cache is capped.

const OPTIONS = {
  /** en-US fields to the second, 24-hour: the wall clock in the zone. */
  wall: {
    locale: 'en-US',
    options: {
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    },
  },
  /** The same, plus the zone's offset as `GMT-04:00` (plain `GMT` at UTC). */
  wallOffset: {
    locale: 'en-US',
    options: {
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'longOffset',
    },
  },
  /** en-CA date and time to the minute, 24-hour. */
  minute: {
    locale: 'en-CA',
    options: {
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    },
  },
  /** en-CA date: `format` gives `YYYY-MM-DD`. */
  date: {
    locale: 'en-CA',
    options: { year: 'numeric', month: '2-digit', day: '2-digit' },
  },
} as const satisfies Record<string, { locale: string; options: Intl.DateTimeFormatOptions }>

export type ZoneFormatKind = keyof typeof OPTIONS

const MAX_FORMATTERS = 64
const formatters = new Map<string, Intl.DateTimeFormat>()

/**
 * A kept formatter of `kind` for `timeZone`. Throws a RangeError for a zone the runtime doesn't
 * know, and keeps nothing for it.
 */
export function zoneFormatter(kind: ZoneFormatKind, timeZone: string): Intl.DateTimeFormat {
  const key = `${kind} ${timeZone}`
  let f = formatters.get(key)
  if (!f) {
    const { locale, options } = OPTIONS[kind]
    // Throws before anything is stored.
    f = new Intl.DateTimeFormat(locale, { ...options, timeZone })
    if (formatters.size >= MAX_FORMATTERS) formatters.clear()
    formatters.set(key, f)
  }
  return f
}
