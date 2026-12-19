import { afterEach, describe, expect, it } from 'vitest'
import { connectLink } from '../api/dictation'
import { setProduct } from '../brand/product'
import { macAppDownload, macAppZip, macSetupLink } from '../components/MacApp'
import { desktopCallback, isDesktopState, safeReturnPath, takeDesktopTicket } from './desktop'

describe('desktop sign-in helpers', () => {
  afterEach(() => {
    delete (window as { webkit?: unknown }).webkit
    setProduct({ edition: 'full' })
  })

  it('accepts only a long URL-safe state', () => {
    expect(isDesktopState('a'.repeat(43))).toBe(true)
    expect(isDesktopState('short')).toBe(false)
    expect(isDesktopState(null)).toBe(false)
    expect(isDesktopState(`${'a'.repeat(40)}&ticket=x`)).toBe(false)
  })

  it('hands the ticket back on the app scheme, encoded', () => {
    expect(desktopCallback('s'.repeat(32), 'a b&c')).toBe(
      `hearth://auth/callback?state=${'s'.repeat(32)}&ticket=a+b%26c`,
    )
  })

  it('uses isolated Voice schemes and download paths when edition is voice', () => {
    setProduct({ edition: 'voice' })
    expect(desktopCallback('s'.repeat(32), 'tkt_1')).toBe(
      `hearth-voice://auth/callback?state=${'s'.repeat(32)}&ticket=tkt_1`,
    )
    expect(macSetupLink('https://voice.example.com')).toBe(
      'hearth-voice://setup?server=https%3A%2F%2Fvoice.example.com',
    )
    expect(connectLink('hdt_abc', 'https://voice.example.com')).toBe(
      'hearth-voice-dictate://connect?token=hdt_abc&server=https%3A%2F%2Fvoice.example.com',
    )
    expect(macAppDownload()).toBe('/downloads/HotsauceVoice.dmg')
    expect(macAppZip()).toBe('/downloads/HotsauceVoice.zip')
    expect(safeReturnPath(undefined)).toBe('/meetings')
  })

  it('takes the ticket only from the Mac app, never from the page', async () => {
    expect(await takeDesktopTicket()).toBeNull()
    Object.assign(window, {
      webkit: { messageHandlers: { hearthTicket: { postMessage: async () => 'tkt_1' } } },
    })
    expect(await takeDesktopTicket()).toBe('tkt_1')
    Object.assign(window, {
      webkit: { messageHandlers: { hearthTicket: { postMessage: async () => null } } },
    })
    expect(await takeDesktopTicket()).toBeNull()
  })

  it('returns only to paths on this site', () => {
    expect(safeReturnPath('/desktop/connect?state=x')).toBe('/desktop/connect?state=x')
    expect(safeReturnPath('//evil.com')).toBe('/today')
    expect(safeReturnPath('https://evil.com')).toBe('/today')
    expect(safeReturnPath(undefined)).toBe('/today')
  })
})
