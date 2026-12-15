import { expect, it, vi } from 'vitest'
import { loadConfig } from '../../config.js'
import { AppleSender, appleAlert } from './apple.js'

it('keeps meeting details private and never forwards Apple endpoints to browser push', async () => {
  const sender = { send: vi.fn() }
  const delivery = new AppleSender(
    loadConfig({ NODE_ENV: 'test', AUTH_MODE: 'dev', HOST_KIND: 'local' }),
    sender,
    async () => false,
  )
  const payload = {
    title: 'Confidential board',
    body: 'Private',
    url: '/today',
    tag: 'meeting-123',
  }
  expect(appleAlert(payload.tag)).not.toContain('Confidential')
  expect(JSON.parse(appleAlert(payload.tag)).destination).toBe('meetings')
  expect(
    await delivery.send(
      {
        endpoint: `apns://production/${'ab'.repeat(32)}`,
        keys: { p256dh: 'user', auth: 'revoked' },
      },
      payload,
    ),
  ).toBe('gone')
  expect(sender.send).not.toHaveBeenCalled()
})
