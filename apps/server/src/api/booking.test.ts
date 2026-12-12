import { describe, expect, it } from 'vitest'
import { clientIp } from './booking.js'

describe('clientIp', () => {
  const from = (headers: Record<string, string>, env: Record<string, string | undefined> = {}) =>
    clientIp((n) => headers[n], env)
  it('uses Fly’s header, and counts IPv6 per /64', () => {
    expect(from({ 'fly-client-ip': '203.0.113.9' })).toBe('203.0.113.9')
    expect(from({ 'fly-client-ip': '2001:db8:1:2:aaaa::1' })).toBe('2001:db8:1:2::/64')
    expect(from({ 'fly-client-ip': '2001:db8:1:2:bbbb:cccc:dddd:eeee' })).toBe('2001:db8:1:2::/64')
    expect(from({ 'fly-client-ip': '2001:db8::1' })).toBe('2001:db8:0:0::/64')
    expect(from({ 'x-forwarded-for': '198.51.100.1, 10.0.0.1' })).toBe('198.51.100.1')
    expect(from({})).toBeNull()
  })

  it('ignores spoofed proxy headers from other platforms on Cloudflare and Fly', () => {
    expect(
      from(
        { 'fly-client-ip': '198.51.100.99', 'cf-connecting-ip': '203.0.113.5' },
        { HOTSAUCE_PLATFORM: 'cloudflare' },
      ),
    ).toBe('203.0.113.5')
    expect(
      from({ 'fly-client-ip': '198.51.100.99' }, { HOTSAUCE_PLATFORM: 'cloudflare' }),
    ).toBeNull()
    expect(from({ 'x-forwarded-for': '198.51.100.99' }, { FLY_APP_NAME: 'hotsauce' })).toBeNull()
  })
})
