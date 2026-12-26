import { describe, expect, it } from 'vitest'
import { signerIp } from './sign.js'

const headers = (h: Record<string, string>) => (name: string) => h[name]

describe('signerIp (the address on the signing audit trail)', () => {
  const spoofed = {
    'cf-connecting-ip': '6.6.6.6',
    'fly-client-ip': '7.7.7.7',
    'x-forwarded-for': '8.8.8.8, 203.0.113.9',
  }

  it('on Cloudflare trusts only the header the edge sets', () => {
    const env = { HOTSAUCE_PLATFORM: 'cloudflare' }
    expect(signerIp(headers({ ...spoofed, 'cf-connecting-ip': '198.51.100.4' }), env)).toBe(
      '198.51.100.4',
    )
    expect(signerIp(headers({ 'x-forwarded-for': '8.8.8.8' }), env)).toBeNull()
  })

  it('on Fly trusts only the header the proxy sets', () => {
    const env = { FLY_APP_NAME: 'hotsauce' }
    expect(signerIp(headers(spoofed), env)).toBe('7.7.7.7')
    expect(signerIp(headers({ 'x-forwarded-for': '8.8.8.8' }), env)).toBeNull()
  })

  it('self-hosted takes the entry the install’s own proxy added, never one the signer sent', () => {
    expect(signerIp(headers(spoofed), {})).toBe('203.0.113.9')
    expect(signerIp(headers({ 'x-forwarded-for': '203.0.113.9' }), {})).toBe('203.0.113.9')
    expect(signerIp(headers({ 'fly-client-ip': '7.7.7.7' }), {})).toBeNull()
  })

  it('keeps IPv6 addresses in full and drops anything that is not an address', () => {
    expect(signerIp(headers({ 'x-forwarded-for': '2001:db8::1:2' }), {})).toBe('2001:db8::1:2')
    expect(signerIp(headers({ 'x-forwarded-for': 'unknown' }), {})).toBeNull()
    expect(signerIp(headers({}), {})).toBeNull()
  })
})
