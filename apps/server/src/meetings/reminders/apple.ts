import type { Config } from '../../config.js'
import { signAppleToken } from '../../crypto/index.js'
import type { PushOptions, PushSender, ReminderPayload } from './sender.js'
import type { PushSubscription } from './store.js'

export function appleConfigured(config: Config) {
  return Boolean(config.APNS_TEAM_ID && config.APNS_KEY_ID && config.APNS_PRIVATE_KEY)
}

// Keep titles, guests and workspace URLs off the lock screen.
export function appleAlert(tag: string) {
  const meeting = tag.startsWith('meeting-')
  return JSON.stringify({
    aps: {
      alert: {
        title: 'Hotsauce',
        body: meeting ? 'You have a meeting update.' : 'You have a workspace update.',
      },
      sound: 'default',
    },
    destination: meeting ? 'meetings' : 'today',
  })
}

export class AppleSender implements PushSender {
  private jwt = ''
  private issued = 0
  constructor(
    private config: Config,
    private browser: PushSender,
    private active: (user: string, grant: string) => Promise<boolean>,
  ) {}

  private authorization(now: number) {
    if (this.jwt && now - this.issued < 2700) return this.jwt
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const data =
      encode({ alg: 'ES256', kid: this.config.APNS_KEY_ID }) +
      '.' +
      encode({ iss: this.config.APNS_TEAM_ID, iat: now })
    const signature = signAppleToken(
      data,
      (this.config.APNS_PRIVATE_KEY ?? '').replace(/\\n/g, '\n'),
    )
    this.jwt = `${data}.${signature.toString('base64url')}`
    this.issued = now
    return this.jwt
  }

  async send(
    sub: PushSubscription,
    payload: ReminderPayload,
    opts?: PushOptions,
  ): Promise<'sent' | 'gone'> {
    if (!sub.endpoint.startsWith('apns:')) return this.browser.send(sub, payload, opts)
    const match = /^apns:\/\/(sandbox|production)\/([0-9a-f]{32,512})$/.exec(sub.endpoint)
    if (!match || !(await this.active(sub.keys.p256dh, sub.keys.auth))) return 'gone'
    if (!appleConfigured(this.config)) throw new Error('Apple notifications unavailable')
    const now = Math.floor(Date.now() / 1000)
    const jwt = this.authorization(now)
    const { connect } = await import('node:http2')
    const origin =
      match[1] === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com'
    return new Promise((resolve, reject) => {
      const client = connect(origin)
      const fail = () => {
        client.destroy()
        reject(new Error('Apple notification delivery failed'))
      }
      client.on('error', fail)
      client.setTimeout(10000, fail)
      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${match[2]}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': this.config.APNS_TOPIC ?? 'work.hotsauce.app',
        'apns-push-type': 'alert',
        'apns-expiration': String(now + (opts?.ttlSeconds ?? 120)),
      })
      req.on('error', fail)
      req.once('response', (headers) => {
        const status = headers[':status']
        client.close()
        if (status === 200) resolve('sent')
        else if (status === 410) resolve('gone')
        else fail()
      })
      req.resume()
      req.end(appleAlert(payload.tag))
    })
  }
}
