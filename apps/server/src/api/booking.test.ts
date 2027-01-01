import { describe, expect, it } from 'vitest'
import { clientIp } from './booking.js'

describe('clientIp', () => {
  const from = (
    headers: Record<string, string>,
    env: Record<string, string | undefined> = {},
    peer?: string,
  ) => clientIp((n) => headers[n], env, peer)

  it('uses Fly’s header on Fly, and counts IPv6 per /64', () => {
    const fly = { FLY_APP_NAME: 'hotsauce' }
    expect(from({ 'fly-client-ip': '203.0.113.9' }, fly)).toBe('203.0.113.9')
    expect(from({ 'fly-client-ip': '2001:db8:1:2:aaaa::1' }, fly)).toBe('2001:db8:1:2::/64')
    expect(from({ 'fly-client-ip': '2001:db8:1:2:bbbb:cccc:dddd:eeee' }, fly)).toBe(
      '2001:db8:1:2::/64',
    )
    expect(from({ 'fly-client-ip': '2001:db8::1' }, fly)).toBe('2001:db8:0:0::/64')
    expect(from({})).toBeNull()
  })

  it('ignores spoofed proxy headers on self-hosted installs and uses rightmost XFF only behind a private proxy', () => {
    expect(from({ 'fly-client-ip': '198.51.100.99' }, {}, '203.0.113.5')).toBe('203.0.113.5')
    expect(from({ 'cf-connecting-ip': '198.51.100.99' }, {}, '203.0.113.5')).toBe('203.0.113.5')
    expect(from({ 'x-forwarded-for': '198.51.100.1, 203.0.113.9' }, {}, '203.0.113.5')).toBe(
      '203.0.113.5',
    )
    expect(from({ 'x-forwarded-for': '198.51.100.1, 203.0.113.9' }, {}, '127.0.0.1')).toBe(
      '203.0.113.9',
    )
    expect(from({ 'fly-client-ip': '198.51.100.99' }, {}, '127.0.0.1')).toBe('127.0.0.1')
    expect(from({ 'x-forwarded-for': '198.51.100.1, 203.0.113.9' })).toBe('203.0.113.9')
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
    expect(from({ 'x-forwarded-for': '::ffff:203.0.113.9' }, {}, '127.0.0.1')).toBe('203.0.113.9')
  })
})
