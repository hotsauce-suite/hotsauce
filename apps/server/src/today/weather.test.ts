import { describe, expect, it, vi } from 'vitest'
import { HotsauceError } from '../errors.js'
import {
  roundPlace,
  summarize,
  toSeries,
  WEATHER_FAILURE_TTL_MS,
  WEATHER_MISSES_PER_MINUTE,
  WEATHER_TTL_MS,
  Weather,
} from './weather.js'

// H6: the header's weather, from MET Norway, rounded and cached.

const NOW = Date.parse('2026-11-13T15:10:00Z')

function met(temps: number[], symbol = 'partlycloudy_day') {
  return {
    properties: {
      meta: { updated_at: '2026-11-13T14:00:00Z' },
      timeseries: temps.map((t, i) => ({
        time: new Date(Date.parse('2026-11-13T15:00:00Z') + i * 3_600_000).toISOString(),
        data: {
          instant: { details: { air_temperature: t } },
          ...(i === 0 ? { next_1_hours: { summary: { symbol_code: symbol } } } : {}),
        },
      })),
    },
  }
}

function fakeFetch(body: unknown, status = 200) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json(body, { status }),
  )
}

describe('Weather', () => {
  it('rounds the place to two decimals', () => {
    expect(roundPlace(44.47589, -73.21234)).toEqual({ lat: 44.48, lon: -73.21 })
  })

  it('summarizes now, and the high and low over the next day', () => {
    const temps = [3, 5, 9, 1, ...Array.from({ length: 30 }, () => 4), 40]
    const view = summarize(met(temps), NOW)
    expect(view).toMatchObject({ temperature: 3, high: 9, low: 1, symbol: 'partlycloudy_day' })
    expect(summarize({}, NOW)).toBeNull()
  })

  it('passes on the wind now, for the clouds in the sky, only when MET gives both parts', () => {
    const body = met([3, 5])
    const first = body.properties.timeseries[0] as { data: { instant: { details: object } } }
    first.data.instant.details = { air_temperature: 3, wind_speed: 4.2, wind_from_direction: 250 }
    expect(summarize(body, NOW)?.wind).toEqual({ speed: 4.2, from: 250 })
    first.data.instant.details = { air_temperature: 3, wind_speed: 4.2 }
    expect(summarize(body, NOW)).not.toHaveProperty('wind')
  })

  it('asks MET with a User-Agent and a rounded place, then answers from its cache', async () => {
    let now = NOW
    const fetch = fakeFetch(met([2, 4]))
    const weather = new Weather({ fetch, now: () => now, version: '0.8.0' })
    await weather.forecast(44.47589, -73.21234)
    await weather.forecast(44.4801, -73.2149)
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0] ?? []
    expect(String(url)).toContain('lat=44.48&lon=-73.21')
    const headers = (init?.headers ?? {}) as Record<string, string>
    expect(headers['User-Agent']).toBe('Hotsauce/0.8.0 https://hotsauce.work')
    now += WEATHER_TTL_MS + 1
    await weather.forecast(44.48, -73.21)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('fails plainly when MET is down, and keeps a stale answer when it has one', async () => {
    let now = NOW
    let down = false
    const fetch = vi.fn(async () =>
      down ? new Response('no', { status: 503 }) : Response.json(met([7, 8])),
    )
    const weather = new Weather({ fetch, now: () => now })
    await expect(new Weather({ fetch: fakeFetch({}, 500) }).forecast(1, 2)).rejects.toThrow(
      HotsauceError,
    )
    await weather.forecast(1, 2)
    down = true
    now += WEATHER_TTL_MS + 1
    await expect(weather.forecast(1, 2)).resolves.toMatchObject({ temperature: 7 })
  })

  it('does not ask MET again for a place that just failed', async () => {
    let now = NOW
    const fetch = fakeFetch({}, 500)
    const weather = new Weather({ fetch, now: () => now })
    await expect(weather.forecast(1, 2)).rejects.toThrow(HotsauceError)
    await expect(weather.forecast(1, 2)).rejects.toThrow(HotsauceError)
    expect(fetch).toHaveBeenCalledTimes(1)
    now += WEATHER_FAILURE_TTL_MS + 1
    await expect(weather.forecast(1, 2)).rejects.toThrow(HotsauceError)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('limits each member’s new places per minute, but not cached ones or other members', async () => {
    let now = NOW
    const fetch = fakeFetch(met([5]))
    const weather = new Weather({ fetch, now: () => now })
    for (let i = 0; i < WEATHER_MISSES_PER_MINUTE; i++) await weather.forecast(i, 0, 'a@x')
    await expect(weather.forecast(50, 0, 'a@x')).rejects.toMatchObject({ code: 'rate_limited' })
    await expect(weather.forecast(0, 0, 'a@x')).resolves.toMatchObject({ temperature: 5 })
    await expect(weather.forecast(50, 0, 'b@x')).resolves.toMatchObject({ temperature: 5 })
    now += 60_001
    await expect(weather.forecast(51, 0, 'a@x')).resolves.toMatchObject({ temperature: 5 })
  })

  it('F1: carries the forecast, each point covering the time until the next', () => {
    const at = (h: number) =>
      new Date(Date.parse('2026-11-13T15:00:00Z') + h * 3_600_000).toISOString()
    const points = [
      {
        time: at(0),
        data: {
          instant: { details: { air_temperature: 4 } },
          next_1_hours: {
            summary: { symbol_code: 'rain' },
            details: { precipitation_amount: 1.2 },
          },
          next_6_hours: {
            summary: { symbol_code: 'cloudy' },
            details: { precipitation_amount: 5 },
          },
        },
      },
      {
        // Last hourly point: the step to the next is 3 hours, so half the 6-hour amount.
        time: at(1),
        data: {
          instant: { details: { air_temperature: 5 } },
          next_1_hours: { summary: { symbol_code: 'rain' }, details: { precipitation_amount: 9 } },
          next_6_hours: { summary: { symbol_code: 'snow' }, details: { precipitation_amount: 4 } },
        },
      },
      {
        time: at(4),
        data: {
          instant: { details: { air_temperature: 2 } },
          next_6_hours: {
            summary: { symbol_code: 'clearsky_night' },
            details: { precipitation_amount: 0 },
          },
        },
      },
      { time: at(10), data: { instant: { details: {} } } },
      { time: at(16), data: { instant: { details: { air_temperature: 1 } } } },
    ]
    expect(toSeries(points)).toEqual([
      { time: at(0), temperature: 4, symbol: 'rain', precipitation: 1.2 },
      { time: at(1), temperature: 5, symbol: 'snow', precipitation: 2 },
      { time: at(4), temperature: 2, symbol: 'clearsky_night', precipitation: 0 },
      { time: at(16), temperature: 1, symbol: 'cloudy', precipitation: 0 },
    ])
    const view = summarize(met([3, 5]), NOW)
    expect(view?.series.map((p) => p.temperature)).toEqual([3, 5])
  })
})
