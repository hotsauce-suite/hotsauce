import { Hono } from 'hono'
import { z } from 'zod'
import { isMemberEmail } from '../auth/index.js'
import { MAX_ABOUT, normalizeEmail } from '../people/index.js'
import { Profile, TrackingUpdate } from '../people/service.js'
import type { AppDeps, AppEnv } from './env.js'
import { sessionOnly, viaFor } from './tokens.js'
import { valid } from './validate.js'

const Email = z.object({
  email: z
    .string()
    .max(254)
    // Hono has already decoded the path parameter.
    .transform((s, ctx) => {
      try {
        return normalizeEmail(s)
      } catch {
        ctx.addIssue({ code: 'custom', message: 'expected an email address' })
        return z.NEVER
      }
    }),
})

const ImportContact = z.object({
  email: z.string().trim().min(3).max(240),
  name: z.string().max(120).optional(),
  role: z.string().max(120).optional(),
  organization: z.string().max(120).optional(),
  location: z.string().max(120).optional(),
  phone: z.string().max(60).optional(),
  linkedIn: z.string().max(300).optional(),
  notes: z.string().max(4000).optional(),
  labels: z.array(z.string().max(40)).max(12).optional(),
})

/** People (ARCHITECTURE §17.4): everyone the member can read about, and the team's About notes. */
export function peopleRoutes(deps: Pick<AppDeps, 'people' | 'googleContacts'>) {
  const { people, googleContacts } = deps
  return new Hono<AppEnv>()
    .get('/people/google-contacts/status', async (c) => {
      c.header('Cache-Control', 'private, no-store')
      return c.json(await googleContacts.status(sessionOnly(c.get('principal'))))
    })
    .get('/people/google-contacts', async (c) => {
      c.header('Cache-Control', 'private, no-store')
      const principal = sessionOnly(c.get('principal'))
      const [listing, existing] = await Promise.all([
        googleContacts.list(principal),
        people.list(principal),
      ])
      const known = new Set(existing.map((p) => p.email.toLowerCase()))
      return c.json({
        contacts: listing.contacts
          .filter((contact) => !isMemberEmail(principal, contact.email))
          .map((contact) => ({
            ...contact,
            exists: known.has(contact.email.toLowerCase()),
          })),
        labels: listing.labels,
        skippedWithoutEmail: listing.skippedWithoutEmail,
      })
    })
    .post(
      '/people/google-contacts/import',
      valid('json', z.object({ contacts: z.array(ImportContact).min(1).max(500) })),
      async (c) => {
        c.header('Cache-Control', 'private, no-store')
        const principal = sessionOnly(c.get('principal'))
        return c.json(
          await people.importContacts(principal, c.req.valid('json').contacts, viaFor(principal)),
        )
      },
    )
    .post(
      '/people/enrichment',
      valid('json', z.object({ action: z.enum(['status', 'enable', 'disable', 'next']) })),
      async (c) => {
        const member = sessionOnly(c.get('principal'))
        c.header('Cache-Control', 'private, no-store')
        return c.json(
          await people.enrichment.run(member, c.req.valid('json').action, () =>
            people.list(member),
          ),
        )
      },
    )
    .get('/people/tracking', async (c) => {
      c.header('Cache-Control', 'private, no-store')
      return c.json(await people.tracking(sessionOnly(c.get('principal'))))
    })
    .put('/people/tracking', valid('json', TrackingUpdate), async (c) => {
      c.header('Cache-Control', 'private, no-store')
      return c.json(await people.tracking(sessionOnly(c.get('principal')), c.req.valid('json')))
    })
    .post(
      '/people/network',
      valid('json', z.object({ tz: z.string().min(1).max(100).optional() }).default({})),
      async (c) => {
        c.header('Cache-Control', 'private, no-store')
        return c.json(await people.network(sessionOnly(c.get('principal')), c.req.valid('json').tz))
      },
    )
    .post('/people/gmail', async (c) => {
      c.header('Cache-Control', 'private, no-store')
      return c.json(await people.gmail(sessionOnly(c.get('principal'))))
    })
    .post(
      '/people/question',
      valid('json', z.object({ question: z.string().trim().min(1).max(300) })),
      async (c) => {
        const principal = sessionOnly(c.get('principal'))
        return c.json(await people.interpret(c.req.valid('json').question, principal))
      },
    )
    .get('/people', valid('query', z.object({ q: z.string().max(200).optional() })), async (c) =>
      c.json({ people: await people.list(c.get('principal'), c.req.valid('query')) }),
    )
    .put(
      '/people/:email/profile',
      valid('param', Email),
      valid(
        'json',
        z.object({
          profile: Profile,
          create: z.boolean(),
          blobOid: z.string().min(1).max(64).nullable(),
        }),
      ),
      async (c) => {
        const principal = c.get('principal')
        return c.json(
          await people.saveAbout(
            principal,
            c.req.valid('param').email,
            c.req.valid('json'),
            viaFor(principal),
          ),
        )
      },
    )
    .get('/people/:email', valid('param', Email), async (c) =>
      c.json(await people.get(c.get('principal'), c.req.valid('param').email)),
    )
    .put(
      '/people/:email/about',
      valid('param', Email),
      valid(
        'json',
        z.object({
          text: z.string().max(MAX_ABOUT),
          blobOid: z.string().min(1).max(64).nullable(),
        }),
      ),
      async (c) => {
        const principal = c.get('principal')
        return c.json(
          await people.saveAbout(
            principal,
            c.req.valid('param').email,
            c.req.valid('json'),
            viaFor(principal),
          ),
        )
      },
    )
    .get(
      '/companies/:domain',
      valid('param', z.object({ domain: z.string().min(1).max(253) })),
      async (c) => c.json(await people.company(c.get('principal'), c.req.valid('param').domain)),
    )
}
