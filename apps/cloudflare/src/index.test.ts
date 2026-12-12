import { Container } from '@cloudflare/containers'
import { describe, expect, it } from 'vitest'
import { STATE_HOST } from './container-env.js'
import * as worker from './index.js'

describe('the Worker module (R10)', () => {
  it('registers the state host where the library looks for it', () => {
    // The base class's static getter reads the library's registry, which is what its
    // ContainerProxy consults; a class field would shadow it and leave the registry empty.
    const read = Object.getOwnPropertyDescriptor(Container, 'outboundByHost')?.get
    const handlers = read?.call(worker.HotsauceServer) as Record<string, unknown> | undefined
    expect(Object.keys(handlers ?? {})).toEqual([STATE_HOST])
    expect(Object.getOwnPropertyDescriptor(worker.HotsauceServer, 'outboundByHost')).toBeUndefined()
  })

  it('exports ContainerProxy, which the library needs to intercept outbound requests', () => {
    expect(worker.ContainerProxy).toBeTypeOf('function')
  })
})

describe('latchableOrigin', () => {
  it('refuses unauthenticated non-setup probes and insecure or internal origins', () => {
    expect(worker.latchableOrigin(new Request('https://probe.workers.dev/'))).toBeNull()
    expect(worker.latchableOrigin(new Request('http://team.example.com/setup'))).toBeNull()
    expect(
      worker.latchableOrigin(
        new Request(`https://${STATE_HOST}/setup`, { headers: { authorization: 'Bearer x' } }),
      ),
    ).toBeNull()
  })

  it('latches HTTPS setup or authenticated requests and localhost dev setup', () => {
    expect(worker.latchableOrigin(new Request('https://team.example.com/setup'))).toBe(
      'https://team.example.com',
    )
    expect(
      worker.latchableOrigin(
        new Request('https://team.example.com/api/me', { headers: { cookie: '__session=abc' } }),
      ),
    ).toBe('https://team.example.com')
    expect(worker.latchableOrigin(new Request('http://localhost:8787/setup'))).toBe(
      'http://localhost:8787',
    )
  })
})
